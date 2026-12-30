/**
 * Read-only health check behind `/dual-mem doctor`: collects OK/WARN/FAIL
 * findings with paths and next-step commands without mutating any file or
 * calling a model/provider.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { access, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { listLegacyActiveBundles } from "./bundle-store.js";
import { CAPTURE_MAX_ACTIVE_PER_PROJECT, type CaptureStore } from "./capture-store.js";
import type { ChangeLog } from "./changes.js";
import { isChangeRecord } from "./changes.js";
import { DEFAULT_CAPTURE_WINDOW, type DualMemConfig } from "./config.js";
import { displayMemoryPath } from "./display-path.js";
import { oneLine as flattenOneLine, truncate } from "./display-text.js";
import { createDomainStores } from "./domain-stores.js";
import { DREAM_COORDINATOR_TTL_MS, type DreamCoordinatorStore } from "./dream-coordinator.js";
import type { NightlyScheduleStore } from "./dream-nightly.js";
import type { SessionEndDreamStateStore } from "./dream-session-end.js";
import type { DreamManualRequestStore, DreamProjectStateStore } from "./dream-state.js";
import { loadDreamViewProject } from "./dream-view.js";
import { errorText } from "./errors.js";
import { hostScopedPath, listHostScopedFiles } from "./host-file.js";
import { formatInjectionLine, type InjectionReport } from "./injection.js";
import { isProfileDocumentName } from "./library-descriptions.js";
import { localIndexStatus } from "./local-index.js";
import type { PendingWrites } from "./pending.js";
import { readPendingSummary } from "./pending-review.js";
import {
  findProfileDocumentIssues,
  formatProfileDocumentIssues,
} from "./profile-document-checks.js";
import { encodeProjectKey } from "./project-key.js";
import type { ProvenanceStore } from "./provenance.js";
import { listLegacyProvisionalDetailed } from "./provisional-store.js";
import { type QuarantineStore, redactSecrets } from "./quarantine.js";
import { type ReviewStore, reviewRootDir } from "./review-store.js";
import type { UsageStore } from "./usage.js";

export type DoctorStatus = "OK" | "WARN" | "FAIL";

export interface DoctorFinding {
  readonly check: string;
  readonly status: DoctorStatus;
  readonly message: string;
  readonly path?: string;
  readonly next?: string;
}

export interface DoctorReport {
  readonly findings: readonly DoctorFinding[];
  readonly counts: { readonly ok: number; readonly warn: number; readonly fail: number };
  /** False when any finding is FAIL. */
  readonly ok: boolean;
}

export interface DoctorOptions {
  readonly config: DualMemConfig;
  readonly projectKey: string;
  readonly userConfigPath?: string;
  readonly projectConfigPath?: string;
  readonly now?: () => Date;
  readonly changeLog?: ChangeLog;
  readonly usage?: UsageStore;
  readonly provenance?: ProvenanceStore;
  readonly quarantine?: QuarantineStore;
  readonly pendingWrites?: PendingWrites;
  readonly reviewStore?: ReviewStore;
  readonly captureStore?: CaptureStore;
  readonly coordinatorStore?: DreamCoordinatorStore;
  readonly projectStateStore?: DreamProjectStateStore;
  readonly manualRequestStore?: DreamManualRequestStore;
  readonly scheduleStore?: NightlyScheduleStore;
  readonly sessionEndStore?: SessionEndDreamStateStore;
  readonly injectionReport?: InjectionReport;
}

/** Maximum findings rendered per check before an "omitted" summary line. */
const MAX_PER_CHECK = 4;
/** Hard cap on total findings returned, keeping doctor output bounded. */
const MAX_FINDINGS = 40;

type TextRead =
  | { readonly exists: false }
  | { readonly exists: true; readonly text?: string; readonly error?: string };

async function readTextIfExists(path: string): Promise<TextRead> {
  try {
    return { exists: true, text: await readFile(path, "utf8") };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { exists: false };
    return { exists: true, error: error instanceof Error ? error.message : String(error) };
  }
}

function oneLine(text: string, limit = 160): string {
  return truncate(flattenOneLine(text, { whitespace: "collapse" }), limit, { ellipsis: "..." });
}

function sanitizeMessage(text: string, limit = 500): string {
  return redactSecrets(oneLine(text, limit));
}

function sanitizePath(path: string): string {
  return oneLine(displayMemoryPath(redactSecrets(path, { genericTokens: false })), 400);
}

async function checkDirReadable(
  dir: string,
): Promise<{ ok: true; exists: boolean } | { ok: false; error: string }> {
  try {
    await readdir(dir);
    return { ok: true, exists: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, exists: false };
    return { ok: false, error: errorText(error) };
  }
}

async function checkConfig(options: DoctorOptions, add: AddFinding): Promise<void> {
  const warnings = options.config.warnings;
  const combined = warnings.join("\n");
  let path = options.userConfigPath ?? options.projectConfigPath;
  if (options.projectConfigPath !== undefined && combined.includes(options.projectConfigPath)) {
    path = options.projectConfigPath;
  } else if (options.userConfigPath !== undefined && combined.includes(options.userConfigPath)) {
    path = options.userConfigPath;
  }
  if (warnings.length > 0) {
    const shown = warnings.slice(0, 3).map(oneLine).join(" | ");
    const more = warnings.length > 3 ? ` | ... and ${warnings.length - 3} more` : "";
    add("config", "WARN", `${warnings.length} configuration warning(s): ${shown}${more}`, {
      path,
      next: "/dual-mem config-fill",
    });
    return;
  }
  const dream = options.config.dream;
  if (dream !== undefined && dream.model === null) {
    add("config", "OK", "configuration valid; dream model is not configured (dreaming disabled)", {
      path,
    });
    return;
  }
  add("config", "OK", "configuration valid", { path });
}

function libraryLabel(location: string): string {
  if (location === "profile" || location === "global") return location;
  if (location === "self") return "self domain";
  return `shared domain ${location}`;
}

async function checkEntries(options: DoctorOptions, add: AddFinding): Promise<void> {
  const config = options.config;
  const { stores } = createDomainStores(config);
  const { libraries: resolved, legacy } = stores.inspectLibraries(options.projectKey);
  const libraries = resolved.map((library) => ({
    label: libraryLabel(library.location),
    dir: library.store.dir,
    store: library.store,
  }));
  let totalEntries = 0;
  const failures: Array<{ label: string; message: string; path: string }> = [];
  const conflictLibraries: Array<{ label: string; count: number; path: string }> = [];
  const profileStyleIssues: string[] = [];
  for (const library of libraries) {
    try {
      const state = await library.store.read();
      totalEntries += state.entries.length;
      if (library.label === "profile") {
        for (const entry of state.entries) {
          if (!isProfileDocumentName(entry.name)) continue;
          const issues = findProfileDocumentIssues({
            body: entry.body,
            description: entry.description,
          });
          if (issues.length > 0) {
            profileStyleIssues.push(`${entry.name}: ${formatProfileDocumentIssues(issues)}`);
          }
        }
      }
      if (state.invalid.length > 0) {
        failures.push({
          label: library.label,
          message: `${state.invalid.length} invalid entry file(s)`,
          path: library.dir,
        });
      }
      if (state.conflicts.length > 0) {
        conflictLibraries.push({
          label: library.label,
          count: state.conflicts.length,
          path: library.dir,
        });
      }
    } catch (error) {
      failures.push({ label: library.label, message: errorText(error), path: library.dir });
    }
  }
  const legacyPaths: string[] = [];
  const legacyProjects = legacy.projectsDir;
  const legacyProjectsCheck = await checkDirReadable(legacyProjects);
  if (!legacyProjectsCheck.ok) {
    failures.push({
      label: "legacy project layout",
      message: `cannot read legacy directory: ${legacyProjectsCheck.error}`,
      path: legacyProjects,
    });
  } else if (legacyProjectsCheck.exists) {
    legacyPaths.push(legacyProjects);
  }
  const legacyMemo = legacy.memoPath;
  const legacyMemoRead = await readTextIfExists(legacyMemo);
  if (legacyMemoRead.exists) legacyPaths.push(legacyMemo);
  if (failures.length > 0) {
    for (const failure of failures.slice(0, MAX_PER_CHECK - 1)) {
      add("entries", "FAIL", `${failure.label}: ${failure.message}`, {
        path: failure.path,
        next: "/dual-mem audit",
      });
    }
    if (failures.length > MAX_PER_CHECK - 1) {
      add(
        "entries",
        "FAIL",
        `${failures.length - (MAX_PER_CHECK - 1)} more librar${failures.length - (MAX_PER_CHECK - 1) === 1 ? "y has" : "ies have"} invalid or unreadable entry files`,
        { next: "/dual-mem audit" },
      );
    }
  }
  for (const conflict of conflictLibraries.slice(0, MAX_PER_CHECK)) {
    add(
      "entries",
      "WARN",
      `${conflict.label}: ${conflict.count} unresolved Syncthing conflict(s); entry bodies are never merged`,
      { path: conflict.path, next: "/dual-mem conflicts" },
    );
  }
  if (legacyPaths.length > 0) {
    add(
      "entries",
      "WARN",
      `legacy memory layout present (${legacyPaths.length} path(s)); migration may be pending`,
      { path: legacyPaths[0], next: "/dual-mem status" },
    );
  }
  if (profileStyleIssues.length > 0) {
    const profileLibrary = libraries.find((library) => library.label === "profile");
    add(
      "entries",
      "WARN",
      `profile document style: ${oneLine(profileStyleIssues.join("; "), 500)}`,
      {
        ...(profileLibrary === undefined ? {} : { path: profileLibrary.dir }),
        next: "/dual-mem dream-nightly",
      },
    );
  }
  if (
    failures.length === 0 &&
    legacyPaths.length === 0 &&
    conflictLibraries.length === 0 &&
    profileStyleIssues.length === 0
  ) {
    add(
      "entries",
      "OK",
      `${libraries.length} librar${libraries.length === 1 ? "y" : "ies"} readable (${totalEntries} entr${totalEntries === 1 ? "y" : "ies"})`,
    );
  }
}

async function checkSidecars(options: DoctorOptions, add: AddFinding): Promise<void> {
  const issues: Array<{ message: string; path: string; next: string }> = [];

  if (options.provenance !== undefined) {
    const state = await options.provenance.read();
    if (!state.ok) {
      const missing = state.message?.includes("is missing") === true;
      if (!missing) {
        issues.push({
          message: state.message ?? "provenance sidecar is unreadable",
          path: state.path,
          next: "/dual-mem audit",
        });
      }
    }
  }

  if (options.usage !== undefined) {
    const inspection = await options.usage.inspect();
    for (const file of inspection.files) {
      if (file.status === "unreadable") {
        issues.push({
          message: `cannot read usage sidecar: ${oneLine(file.error ?? "")}`,
          path: file.path,
          next: "/dual-mem status reset",
        });
      } else if (file.status === "damaged") {
        issues.push({
          message: "usage sidecar is damaged",
          path: file.path,
          next: "/dual-mem status reset",
        });
      }
    }
  }

  if (options.quarantine !== undefined) {
    const inspection = await options.quarantine.inspect();
    if (!inspection.ok) {
      issues.push({
        message: oneLine(inspection.message),
        path: inspection.dir,
        next: "/dual-mem quarantine list",
      });
    } else if (inspection.damaged.length > 0) {
      issues.push({
        message: `${inspection.damaged.length} damaged quarantine record(s)`,
        path: inspection.damaged[0] ?? inspection.dir,
        next: "/dual-mem quarantine list",
      });
    }
  }

  if (issues.length === 0) {
    add("sidecars", "OK", "provenance, usage and quarantine sidecars are readable");
    return;
  }
  for (const issue of issues.slice(0, MAX_PER_CHECK - 1)) {
    add("sidecars", "WARN", issue.message, { path: issue.path, next: issue.next });
  }
  if (issues.length > MAX_PER_CHECK - 1) {
    add("sidecars", "WARN", `${issues.length - (MAX_PER_CHECK - 1)} more sidecar problem(s)`, {
      next: "/dual-mem audit",
    });
  }
}

async function checkChangeLog(options: DoctorOptions, add: AddFinding): Promise<void> {
  const local =
    options.changeLog?.filePath ?? hostScopedPath(options.config.dataDir, "changes", ".jsonl");
  const paths = await listHostScopedFiles(dirname(local), "changes", ".jsonl");
  if (paths.length === 0) {
    add("change-log", "OK", "no change log yet", { path: local });
    return;
  }
  let valid = 0;
  let malformed = 0;
  let malformedPath: string | undefined;
  for (const path of paths) {
    const read = await readTextIfExists(path);
    if (!read.exists) {
      add("change-log", "FAIL", "cannot read change log: missing", { path, next: "/dual-mem log" });
      return;
    }
    if (read.error !== undefined || read.text === undefined) {
      add("change-log", "FAIL", `cannot read change log: ${oneLine(read.error ?? "unreadable")}`, {
        path,
        next: "/dual-mem log",
      });
      return;
    }
    for (const line of read.text.split(/\r?\n/)) {
      if (line.trim() === "") continue;
      try {
        if (isChangeRecord(JSON.parse(line))) valid += 1;
        else {
          malformed += 1;
          malformedPath ??= path;
        }
      } catch {
        malformed += 1;
        malformedPath ??= path;
      }
    }
  }
  if (malformed > 0) {
    add(
      "change-log",
      "WARN",
      `${malformed} malformed line(s) in change log (${valid} valid record(s))`,
      { path: malformedPath ?? local, next: "/dual-mem log" },
    );
    return;
  }
  add("change-log", "OK", `${valid} change-log record(s) readable`, {
    path: paths[0] ?? local,
  });
}

async function reviewMigrationDone(dataDir: string, projectKey: string): Promise<boolean> {
  try {
    await access(join(reviewRootDir(dataDir, projectKey), "migrated-v2.json"));
    return true;
  } catch {
    return false;
  }
}

async function checkReviews(options: DoctorOptions, add: AddFinding): Promise<void> {
  let damaged = 0;
  let conflicts = 0;
  let firstConflict: string | undefined;
  let firstDamaged: string | undefined;
  const pendingPath = options.reviewStore?.pendingDir(options.projectKey);
  if (options.reviewStore !== undefined) {
    const listing = await options.reviewStore.listDetailed(options.projectKey, {
      readOnly: true,
    });
    damaged += listing.invalid.length;
    if (listing.invalid.length > 0) firstDamaged ??= listing.invalid[0]?.path;
    conflicts += listing.conflicts.length;
    if (listing.conflicts.length > 0) firstConflict ??= listing.conflicts[0]?.canonicalPath;
  }
  if (!(await reviewMigrationDone(options.config.dataDir, options.projectKey))) {
    const legacy = await listLegacyProvisionalDetailed(
      options.config.dataDir,
      options.projectKey,
    ).catch(() => undefined);
    if (legacy !== undefined) {
      damaged += legacy.invalid.length;
      if (legacy.invalid.length > 0) firstDamaged ??= legacy.invalid[0]?.path;
    }
  }
  const totalPending = (
    await readPendingSummary(options.config, options.projectKey, options.pendingWrites)
  ).total;
  if (damaged > 0) {
    add("reviews", "WARN", `${damaged} unreadable review or provisional file(s)`, {
      path: firstDamaged ?? pendingPath,
      next: "/dual-mem pending",
    });
  }
  if (conflicts > 0) {
    add("reviews", "WARN", `${conflicts} unresolved Syncthing conflict(s)`, {
      path: firstConflict ?? pendingPath,
      next: "/dual-mem conflicts",
    });
  }
  if (totalPending > 0) {
    add("reviews", "WARN", `${totalPending} pending item(s) awaiting review`, {
      path: pendingPath,
      next: "/dual-mem pending",
    });
  }
  if (damaged === 0 && totalPending === 0 && conflicts === 0) {
    add("reviews", "OK", "no pending reviews and no unreadable review files", {
      path: pendingPath,
    });
  }
}

async function checkBundles(options: DoctorOptions, add: AddFinding): Promise<void> {
  const store = options.reviewStore;
  if (store === undefined) {
    add("bundles", "OK", "proposal bundle store unavailable; nothing to check");
    return;
  }
  const activeDir = store.pendingDir(options.projectKey);
  try {
    const listing = await store.listDetailed(options.projectKey, { readOnly: true });
    const canonicalPending = listing.pending.filter((item) => item.kind === "bundle").length;
    const canonicalInvalid = listing.invalid.length;
    const legacy = (await reviewMigrationDone(options.config.dataDir, options.projectKey))
      ? undefined
      : await listLegacyActiveBundles(options.config.dataDir, options.projectKey).catch(
          () => undefined,
        );
    const legacyPending =
      legacy === undefined
        ? 0
        : legacy.bundles.filter((bundle) => bundle.status === "pending").length;
    const legacyInvalid = legacy?.invalid.length ?? 0;
    const legacyConflicts = legacy?.conflicts.length ?? 0;
    const invalid = canonicalInvalid + legacyInvalid;
    const pending = canonicalPending + legacyPending;
    if (legacyConflicts > 0) {
      add("bundles", "WARN", `${legacyConflicts} unresolved Syncthing conflict(s)`, {
        path: activeDir,
        next: "/dual-mem conflicts",
      });
    }
    if (invalid > 0) {
      add("bundles", "WARN", `${invalid} invalid proposal bundle file(s)`, {
        path: activeDir,
        next: "/dual-mem pending",
      });
    }
    if (pending > 0) {
      add("bundles", "WARN", `${pending} pending proposal bundle(s) awaiting review`, {
        path: activeDir,
        next: "/dual-mem pending",
      });
    }
    if (invalid === 0 && pending === 0 && legacyConflicts === 0) {
      add("bundles", "OK", "no pending proposal bundles", { path: activeDir });
    }
  } catch (error) {
    add("bundles", "FAIL", `cannot read proposal bundles: ${oneLine(errorText(error))}`, {
      path: activeDir,
      next: "/dual-mem pending",
    });
  }
}

async function checkJournals(options: DoctorOptions, add: AddFinding): Promise<void> {
  const store = options.reviewStore;
  if (store === undefined) {
    add("journal", "OK", "transaction journal unavailable; nothing to check");
    return;
  }
  const dir = store.journalDir(options.projectKey);
  let paths: string[];
  try {
    paths = await store.listJournalPaths(options.projectKey);
  } catch (error) {
    add("journal", "FAIL", `cannot list transaction journals: ${oneLine(errorText(error))}`, {
      path: dir,
      next: "/dual-mem pending",
    });
    return;
  }
  if (paths.length === 0) {
    add("journal", "OK", "no pending transaction journals", { path: dir });
    return;
  }
  let unreadable = 0;
  let firstUnreadable: string | undefined;
  const states: string[] = [];
  let firstPath: string | undefined;
  for (const path of paths) {
    try {
      const journal = await store.readJournal(options.projectKey, path);
      states.push(journal.state);
      firstPath ??= path;
    } catch {
      unreadable += 1;
      firstUnreadable ??= path;
    }
  }
  if (unreadable > 0) {
    add("journal", "FAIL", `${unreadable} unreadable transaction journal(s)`, {
      path: firstUnreadable ?? dir,
      next: "/dual-mem pending",
    });
  }
  if (states.length > 0) {
    const counts = new Map<string, number>();
    for (const state of states) counts.set(state, (counts.get(state) ?? 0) + 1);
    const breakdown = [...counts.entries()].map(([state, count]) => `${state} ${count}`).join(", ");
    add("journal", "WARN", `${states.length} unfinished transaction journal(s) (${breakdown})`, {
      path: firstPath ?? dir,
      next: "/dual-mem pending",
    });
  }
}

async function checkCoordinator(options: DoctorOptions, add: AddFinding): Promise<void> {
  const store = options.coordinatorStore;
  if (store === undefined) return;
  const inspection = await store.inspectLease(options.projectKey);
  const path = inspection.path;
  if (inspection.status === "missing") {
    add("coordinator", "OK", "no coordinator lease recorded", { path });
    return;
  }
  if (inspection.status === "unreadable") {
    add("coordinator", "WARN", `coordinator lease is unreadable: ${oneLine(inspection.error)}`, {
      path,
      next: "/dual-mem dream-nightly",
    });
    return;
  }
  if (inspection.status === "damaged") {
    add("coordinator", "WARN", "coordinator lease is damaged", {
      path,
      next: "/dual-mem dream-nightly",
    });
    return;
  }
  const lease = inspection.lease;
  const now = (options.now ?? (() => new Date()))().getTime();
  const heartbeat = Date.parse(String(lease.heartbeatAt));
  if (!Number.isFinite(heartbeat) || now - heartbeat > DREAM_COORDINATOR_TTL_MS) {
    add(
      "coordinator",
      "WARN",
      `coordinator lease is stale (pid ${String(lease.pid)}, heartbeat ${String(lease.heartbeatAt)})`,
      { path, next: "/dual-mem dream-nightly" },
    );
    return;
  }
  add("coordinator", "OK", `coordinator lease active (pid ${String(lease.pid)})`, { path });
}

async function checkDreamState(options: DoctorOptions, add: AddFinding): Promise<void> {
  const store = options.projectStateStore;
  if (store === undefined) return;
  const path = store.pathFor(options.projectKey);
  const read = await readTextIfExists(path);
  if (!read.exists) {
    add("dream-state", "OK", "no dream project state yet", { path });
    return;
  }
  if (read.error !== undefined || read.text === undefined) {
    add("dream-state", "WARN", `dream project state is unreadable: ${oneLine(read.error ?? "")}`, {
      path,
      next: "/dual-mem dream-view",
    });
    return;
  }
  const state = await store.load(options.projectKey);
  if (state === undefined) {
    add("dream-state", "WARN", "dream project state is damaged", {
      path,
      next: "/dual-mem dream-view",
    });
    return;
  }
  const last = state.last;
  if (last?.outcome === "failed") {
    const detail = last.error !== undefined ? `: ${oneLine(last.error)}` : "";
    add("dream-state", "WARN", `last dream run failed${detail}`, {
      path,
      next: "/dual-mem dream-retry",
    });
    return;
  }
  const active = state.active;
  if (active !== undefined) {
    const now = (options.now ?? (() => new Date()))().getTime();
    const heartbeat = Date.parse(active.heartbeatAt);
    if (Number.isFinite(heartbeat) && now - heartbeat > DREAM_COORDINATOR_TTL_MS) {
      add("dream-state", "WARN", "active dream state heartbeat is stale", {
        path,
        next: "/dual-mem dream-nightly",
      });
      return;
    }
  }
  add("dream-state", "OK", "dream project state readable", { path });
}

async function checkDreamSchedule(options: DoctorOptions, add: AddFinding): Promise<void> {
  const schedule = options.scheduleStore;
  if (schedule === undefined) return;
  const path = schedule.pathFor(options.projectKey);
  const read = await readTextIfExists(path);
  if (!read.exists) {
    if (options.config.dream?.nightly.enabled === true) {
      add("schedule", "WARN", "nightly dreaming is enabled but no schedule state exists yet", {
        path,
        next: "/dual-mem dream-nightly",
      });
    } else {
      add("schedule", "OK", "nightly dreaming is disabled and no schedule state exists", { path });
    }
  } else {
    const state = await schedule.load(options.projectKey);
    if (state === undefined) {
      add("schedule", "WARN", "nightly schedule state is unreadable", {
        path,
        next: "/dual-mem dream-nightly",
      });
    } else if (
      state.failureCount > 0 ||
      state.nextRunKind === "retry" ||
      state.lastError !== undefined
    ) {
      const error = state.lastError === undefined ? "" : `: ${oneLine(state.lastError)}`;
      add(
        "schedule",
        "WARN",
        `nightly dream retry pending (failures ${state.failureCount}, next ${state.nextRunAt})${error}`,
        { path, next: "/dual-mem dream-retry" },
      );
    } else {
      add("schedule", "OK", `next nightly dream at ${state.nextRunAt}`, { path });
    }
  }

  if (options.sessionEndStore !== undefined) {
    const sessionPath = options.sessionEndStore.pathFor(options.projectKey);
    const sessionRead = await readTextIfExists(sessionPath);
    if (sessionRead.exists) {
      const state = await options.sessionEndStore.load(options.projectKey);
      if (state === undefined) {
        add("schedule", "WARN", "session-end dream state is unreadable", {
          path: sessionPath,
          next: "/dual-mem dream-nightly",
        });
      } else if (state.lastError !== undefined) {
        add("schedule", "WARN", `session-end dream last failed: ${oneLine(state.lastError)}`, {
          path: sessionPath,
          next: "/dual-mem dream-retry",
        });
      }
    }
  }

  if (options.manualRequestStore !== undefined) {
    const requestPath = options.manualRequestStore.pathFor(options.projectKey);
    const requestRead = await readTextIfExists(requestPath);
    if (requestRead.exists) {
      const request = await options.manualRequestStore.load(options.projectKey);
      if (request === undefined) {
        add("schedule", "WARN", "manual dream request file is unreadable", {
          path: requestPath,
          next: "/dual-mem dream-nightly",
        });
      } else {
        add("schedule", "WARN", "a manual dream request is pending", {
          path: requestPath,
          next: "/dual-mem dream-nightly",
        });
      }
    }
  }
}

async function checkCheckpoint(options: DoctorOptions, add: AddFinding): Promise<void> {
  const encoded = encodeProjectKey(options.projectKey);
  const directory = join(options.config.dataDir, "dream-durable", encoded);
  try {
    await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      add("checkpoint", "OK", "no durable dream checkpoint yet", { path: directory });
      return;
    }
    add(
      "checkpoint",
      "WARN",
      `durable dream checkpoint directory is unreadable: ${oneLine(errorText(error))}`,
      { path: directory, next: "/dual-mem dream-view" },
    );
    return;
  }
  try {
    const loaded = await loadDreamViewProject(directory, {
      dataDir: options.config.dataDir,
      now: (options.now ?? (() => new Date()))(),
    });
    if (!loaded.ok) {
      add(
        "checkpoint",
        "WARN",
        `durable dream checkpoint is unreadable: ${oneLine(loaded.message)}`,
        {
          path: directory,
          next: "/dual-mem dream-view",
        },
      );
      return;
    }
    const progress = loaded.data.progress;
    if (progress?.outcome === "failed" || progress?.error !== undefined) {
      const detail = progress.error === undefined ? "" : `: ${oneLine(progress.error)}`;
      add("checkpoint", "WARN", `durable dream checkpoint reports a failed run${detail}`, {
        path: directory,
        next: "/dual-mem dream-retry",
      });
      return;
    }
    const failedCheckpoint = loaded.data.checkpoints.find((item) => item.error !== undefined);
    if (failedCheckpoint !== undefined) {
      add("checkpoint", "WARN", `checkpoint error: ${oneLine(failedCheckpoint.error ?? "")}`, {
        path: directory,
        next: "/dual-mem dream-retry",
      });
      return;
    }
    add(
      "checkpoint",
      "OK",
      `durable dream checkpoint readable (${loaded.data.checkpoints.length} checkpoint(s))`,
      { path: directory },
    );
  } catch (error) {
    add(
      "checkpoint",
      "WARN",
      `durable dream checkpoint is unreadable: ${oneLine(errorText(error))}`,
      {
        path: directory,
        next: "/dual-mem dream-view",
      },
    );
  }
}

async function checkCapture(options: DoctorOptions, add: AddFinding): Promise<void> {
  const store = options.captureStore;
  if (store === undefined) return;
  const recordsDir = store.recordsDir(options.projectKey);
  const archiveDir = store.archiveDir(options.projectKey);
  const window = options.config.capture?.window ?? DEFAULT_CAPTURE_WINDOW;
  const recordsCheck = await checkDirReadable(recordsDir);
  const archiveCheck = await checkDirReadable(archiveDir);
  let hadIssue = false;
  if (!recordsCheck.ok) {
    add(
      "capture",
      "WARN",
      `capture records directory is unreadable: ${oneLine(recordsCheck.error)}`,
      {
        path: recordsDir,
        next: "/dual-mem status",
      },
    );
    hadIssue = true;
  }
  if (!archiveCheck.ok) {
    add(
      "capture",
      "WARN",
      `capture archive directory is unreadable: ${oneLine(archiveCheck.error)}`,
      {
        path: archiveDir,
        next: "/dual-mem status",
      },
    );
    hadIssue = true;
  }
  try {
    const history = await store.readHistory(options.projectKey);
    if (history.unreadable > 0) {
      add("capture", "WARN", `${history.unreadable} unreadable capture record(s)`, {
        path: recordsDir,
        next: "/dual-mem status",
      });
      hadIssue = true;
    }
  } catch (error) {
    add("capture", "WARN", `cannot read capture records: ${oneLine(errorText(error))}`, {
      path: recordsDir,
      next: "/dual-mem status",
    });
    return;
  }
  if (hadIssue) return;
  try {
    const counts = await store.counts(options.projectKey, window);
    const nearLimit = Math.floor(CAPTURE_MAX_ACTIVE_PER_PROJECT * 0.8);
    if (counts.active >= CAPTURE_MAX_ACTIVE_PER_PROJECT) {
      add(
        "capture",
        "FAIL",
        `capture backlog is at the active limit (${counts.active}/${CAPTURE_MAX_ACTIVE_PER_PROJECT})`,
        { path: recordsDir, next: "/dual-mem dream-nightly" },
      );
    } else if (counts.active >= nearLimit) {
      add(
        "capture",
        "WARN",
        `capture backlog is near the active limit (${counts.active}/${CAPTURE_MAX_ACTIVE_PER_PROJECT})`,
        { path: recordsDir, next: "/dual-mem dream-nightly" },
      );
    } else if (counts.outsideWindow > 0) {
      add(
        "capture",
        "WARN",
        `${counts.outsideWindow} capture record(s) outside the ${window}-record dream window`,
        { path: recordsDir, next: "/dual-mem dream-nightly" },
      );
    } else {
      add(
        "capture",
        "OK",
        `${counts.active} active capture record(s) within the ${window}-record window`,
        { path: recordsDir },
      );
    }
  } catch (error) {
    add("capture", "WARN", `cannot count capture backlog: ${oneLine(errorText(error))}`, {
      path: recordsDir,
      next: "/dual-mem status",
    });
  }
}

type AddFinding = (
  check: string,
  status: DoctorStatus,
  message: string,
  extra?: { readonly path?: string; readonly next?: string },
) => void;

function formatBuiltAt(value: string): string {
  const time = Number(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : value;
}

async function checkLocalIndex(options: DoctorOptions, add: AddFinding): Promise<void> {
  const status = localIndexStatus(options.config.dataDir);
  const path = status.path;
  if (!status.available) {
    add(
      "index",
      "WARN",
      `local index unavailable, search uses in-memory lexical fallback: ${status.reason ?? "unknown reason"}`,
      {
        ...(path === undefined ? {} : { path }),
        next: "see the reason above; the next search rebuilds the index when SQLite FTS5 is available",
      },
    );
    return;
  }
  if (status.reason === "not built yet") {
    add(
      "index",
      "OK",
      "local index not in use yet: built on the first search",
      path === undefined ? undefined : { path },
    );
    return;
  }
  const builtAt = status.builtAt === undefined ? "unknown" : formatBuiltAt(status.builtAt);
  add(
    "index",
    "OK",
    `local index in use: ${status.entries ?? 0} entries, built ${builtAt}`,
    path === undefined ? undefined : { path },
  );
}

async function checkInjection(options: DoctorOptions, add: AddFinding): Promise<void> {
  const report = options.injectionReport;
  if (report === undefined) return;
  const message = formatInjectionLine(report);
  const ratio = report.capChars > 0 ? report.totalChars / report.capChars : 0;
  if (report.overCapBy > 0) {
    add("injection", "FAIL", message, {
      next: "delete or shorten entries, or raise limits.injection",
    });
  } else if (ratio >= 0.8) {
    add("injection", "WARN", message, {
      next: "injection is above 80% of limits.injection; delete entries before it truncates",
    });
  } else {
    add("injection", "OK", message);
  }
}

/** Run every read-only health check and return bounded findings. */
export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
  const findings: DoctorFinding[] = [];
  const add: AddFinding = (check, status, message, extra) => {
    findings.push({
      check,
      status,
      message: sanitizeMessage(message),
      ...(extra?.path === undefined ? {} : { path: sanitizePath(extra.path) }),
      ...(extra?.next === undefined ? {} : { next: sanitizeMessage(extra.next) }),
    });
  };
  await checkConfig(options, add);
  await checkEntries(options, add);
  await checkSidecars(options, add);
  await checkChangeLog(options, add);
  await checkReviews(options, add);
  await checkBundles(options, add);
  await checkJournals(options, add);
  await checkCoordinator(options, add);
  await checkDreamState(options, add);
  await checkDreamSchedule(options, add);
  await checkCheckpoint(options, add);
  await checkCapture(options, add);
  await checkInjection(options, add);
  await checkLocalIndex(options, add);

  const byCheck = new Map<string, DoctorFinding[]>();
  for (const finding of findings) {
    const list = byCheck.get(finding.check) ?? [];
    list.push(finding);
    byCheck.set(finding.check, list);
  }
  const bounded: DoctorFinding[] = [];
  for (const [check, list] of byCheck) {
    for (const finding of list.slice(0, MAX_PER_CHECK)) bounded.push(finding);
    if (list.length > MAX_PER_CHECK) {
      bounded.push({
        check,
        status: "WARN",
        message: `${list.length - MAX_PER_CHECK} more finding(s) omitted`,
      });
    }
  }
  const finalFindings = bounded.slice(0, MAX_FINDINGS);
  if (bounded.length > MAX_FINDINGS) {
    finalFindings.push({
      check: "output",
      status: "WARN",
      message: `${bounded.length - MAX_FINDINGS} more finding(s) omitted`,
    });
  }
  let ok = 0;
  let warn = 0;
  let fail = 0;
  for (const finding of findings) {
    if (finding.status === "OK") ok += 1;
    else if (finding.status === "WARN") warn += 1;
    else fail += 1;
  }
  return { findings: finalFindings, counts: { ok, warn, fail }, ok: fail === 0 };
}

/** Render a doctor report as a bounded, human-readable block. */
export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = ["pi-dual-mem doctor (read-only, nothing was changed)", ""];
  for (const finding of report.findings) {
    lines.push(
      `${finding.status.padEnd(4)} ${finding.check.padEnd(12)} ${sanitizeMessage(finding.message, 240)}`,
    );
    if (finding.path !== undefined) lines.push(`     path: ${sanitizePath(finding.path)}`);
    if (finding.next !== undefined) lines.push(`     next: ${sanitizeMessage(finding.next, 400)}`);
  }
  lines.push("");
  lines.push(
    `summary: ${report.counts.ok} OK, ${report.counts.warn} WARN, ${report.counts.fail} FAIL`,
  );
  return lines.join("\n");
}
