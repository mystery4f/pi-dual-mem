/**
 * `/dual-mem` command: status, show, domain new, refresh, log, undo, pending and more.
 * the human-facing view of every memory library; show prints one library's
 * entries with their sidecar timestamps; the write commands expose the
 * append-only change history.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join, relative } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import type { BundleStore } from "../bundle-store.js";
import {
  type BundleTransactionOptions,
  confirmBundle,
  rejectBundle,
} from "../bundle-transaction.js";
import { indexCapacity } from "../capacity.js";
import { formatCaptureClearReport, formatCaptureInspectReport } from "../capture-report.js";
import type { CaptureClearResult, CaptureInspectResult, CaptureStore } from "../capture-store.js";
import { resolveCaptureProject } from "../capture-store.js";
import type { ChangeLog, ChangeRecord } from "../changes.js";
import {
  DEFAULT_CAPTURE_WINDOW,
  DEFAULT_CURATE_MAX_PENDING,
  DEFAULT_DESCRIPTION_CHAR_LIMIT,
  DEFAULT_ENTRY_BODY_CHAR_LIMIT,
  DEFAULT_INDEX_CHAR_LIMIT,
  type DualMemConfig,
} from "../config.js";
import {
  addDomainDefinition,
  fillConfigDefaults,
  loadConfigDraft,
  saveConfigDraft,
} from "../config-writer.js";
import { displayMemoryPath } from "../display-path.js";
import { formatDoctorReport, runDoctor } from "../doctor.js";
import { renderDomainHeading, SELF_DOMAIN_HEADING } from "../domain-heading.js";
import type { DomainStores, MemoryLocation } from "../domain-stores.js";
import { DREAM_ROUND_REQUEST_MAX_CHARS } from "../dream.js";
import type { DreamCoordinatorStore } from "../dream-coordinator.js";
import type { NightlyScheduleStore } from "../dream-nightly.js";
import type { SessionEndDreamStateStore } from "../dream-session-end.js";
import {
  activeDreamSession,
  type DreamManualRequestStore,
  type DreamProjectStateStore,
} from "../dream-state.js";
import {
  type DreamViewProjectData,
  listDreamViewProjects,
  loadDreamViewProject,
} from "../dream-view.js";
import { deleteEntryFromStore } from "../entry-delete.js";
import { type EntryRecord, indexDetail } from "../entry-file.js";
import { type EntryStore, renderEntryIndexBlock } from "../entry-store.js";
import { formatDate } from "../format-date.js";
import { hostScopedPath } from "../host-file.js";
import { formatMemorySearchReport, searchMemories } from "../memory-search.js";
import {
  formatPendingBacklogWarningForCount,
  formatPendingDetails,
  formatPendingSummary,
  PendingWriteStaleError,
  type PendingWrites,
} from "../pending.js";
import {
  bundleFailureState,
  loadPendingBundleReview,
  type PendingBundleEntry,
  type PendingMeta,
} from "../pending-bundles.js";
import {
  effectiveProvenance,
  type ProvenanceLevel,
  type ProvenanceStore,
  provenanceCounts,
  provenanceLabel,
} from "../provenance.js";
import type { ProvisionalStore } from "../provisional-store.js";
import type { QuarantineStore } from "../quarantine.js";
import { readPendingSummary } from "../recall-pending.js";
import type { RejectionInput, ReviewItem, ReviewStore } from "../review-store.js";
import {
  persistSessionDomains,
  readSessionDomains,
  resolveActiveDomains,
} from "../session-domains.js";
import type { SnapshotService } from "../snapshot.js";
import { ConfigPanel, type ConfigPanelResult } from "../ui/config-panel.js";
import { buildDomainSelectorItems, DomainSelector } from "../ui/domain-selector.js";
import { DreamViewPanel } from "../ui/dream-view-panel.js";
import { type DetailRefresher, startDetailRefresher } from "../ui/dream-view-refresh.js";
import { MemoryPanel, type MemoryPanelLibrary } from "../ui/memory-panel.js";
import { type PendingActionResult, PendingPanel } from "../ui/pending-panel.js";
import { undoLastChange } from "../undo.js";
import { type UsageStore, usageKey } from "../usage.js";
import { WorkModeFeedbackStore } from "../work-mode-feedback.js";

export interface MemoryCommandOptions {
  readonly domainStores: DomainStores;
  readonly snapshots: SnapshotService;
  readonly usage?: UsageStore;
  readonly provenance?: ProvenanceStore;
  readonly quarantine?: QuarantineStore;
  readonly changeLog?: ChangeLog;
  readonly pendingWrites?: PendingWrites;
  readonly bundleStore?: BundleStore;
  readonly reviewStore?: ReviewStore;
  readonly provisionalStore?: ProvisionalStore;
  /** Pull the authoritative shared pending pool before showing or acting on pending views. */
  readonly reconcilePending?: (ctx: ExtensionCommandContext) => Promise<void>;
  readonly onChanged?: (ctx: ExtensionCommandContext) => Promise<void>;
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => DualMemConfig;
  /** Read-only config load for `/dual-mem doctor` (no apply/debug side effects). */
  readonly loadDoctorConfig?: (cwd: string) => DualMemConfig;
  /** The user config file `/dual-mem domain new` and `/dual-mem config-fill` write to. */
  readonly userConfigPath?: string;
  /** Apply a session-level domain selection and refresh the live layout. */
  readonly onSessionDomainsChanged?: (
    domains: readonly string[],
    ctx: ExtensionCommandContext,
  ) => Promise<void> | void;
  /** Run one manual dream cycle; undefined disables the subcommand. */
  readonly dream?: (
    ctx: ExtensionCommandContext,
    runOptions?: { readonly request?: string },
  ) => Promise<void>;
  /** Steer a live dream run; "steered" admitted, "idle" the run ended, undefined no live run here. */
  readonly dreamSay?: (
    ctx: ExtensionCommandContext,
    text: string,
  ) => Promise<"steered" | "idle" | undefined>;
  /** Retry the last failed dream; undefined disables the subcommand. */
  readonly dreamRetry?: (ctx: ExtensionCommandContext) => Promise<void>;
  /** Reset this project's dream conversation, refusing while a dream run is active. */
  readonly dreamReset?: (ctx: ExtensionCommandContext) => Promise<void>;
  /** True while a dream run is in flight; dream-view uses it for its live label. */
  readonly isDreamRunning?: () => boolean;
  /** Clock and heartbeat TTL used when projecting shared dream state. */
  readonly now?: () => Date;
  readonly dreamStateTtlMs?: number;
  /** How often the open dream-view panel re-reads the selected project (ms). */
  readonly dreamViewRefreshMs?: number;
  /** How often the open pending review panel refreshes while visible (ms). */
  readonly pendingRefreshMs?: number;
  /** Optional capture/provisional counters shown by `/dual-mem status`. */
  readonly captureStatus?: (ctx: ExtensionCommandContext) => Promise<
    | {
        readonly active: number;
        readonly outsideWindow: number;
        readonly refused: number;
      }
    | undefined
  >;
  /** Stores inspected by the read-only doctor health check. */
  readonly captureStore?: CaptureStore;
  readonly coordinatorStore?: DreamCoordinatorStore;
  readonly projectStateStore?: DreamProjectStateStore;
  readonly manualRequestStore?: DreamManualRequestStore;
  readonly scheduleStore?: NightlyScheduleStore;
  readonly sessionEndStore?: SessionEndDreamStateStore;
  /** Cross-project work-mode feedback ledger read by `/dual-mem feedback`. */
  readonly feedbackStore?: WorkModeFeedbackStore;
}

/** Default refresh interval of the open dream-view panel (ms). */
const DEFAULT_DREAM_VIEW_REFRESH_MS = 1_000;

/** Default live refresh interval of the open pending review panel (ms). */
const DEFAULT_PENDING_REFRESH_MS = 1_000;

interface LibraryReport {
  readonly location: MemoryLocation;
  readonly label: string;
  readonly store: EntryStore;
  readonly entries: readonly EntryRecord[];
  readonly indexUsage: number;
  readonly invalid: number;
  readonly provenance?: Readonly<Record<string, ProvenanceLevel>>;
  readonly error?: string;
}

function dreamRoundRequestError(request: string): string | undefined {
  if (request.length > DREAM_ROUND_REQUEST_MAX_CHARS)
    return `Dream round request must be at most ${DREAM_ROUND_REQUEST_MAX_CHARS} characters.`;
  const reservedTag = [
    "<memory-data>",
    "</memory-data>",
    "<round-request>",
    "</round-request>",
  ].find((tag) => request.includes(tag));
  if (reservedTag !== undefined)
    return `Dream round request cannot contain the reserved tag ${reservedTag}.`;
  return undefined;
}

export function registerMemoryCommand(pi: ExtensionAPI, options: MemoryCommandOptions): void {
  pi.registerCommand("dual-mem", {
    description:
      "Show domain memory status, search entries, refresh, log, undo, or review pending writes",
    getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
      const parts = prefix.split(/\s+/);
      const trailing = /\s$/.test(prefix);
      const head = (trailing ? parts : parts.slice(0, -1)).filter(Boolean);
      const current = trailing ? "" : (parts.at(-1) ?? "");
      const pick = (items: AutocompleteItem[]): AutocompleteItem[] | null => {
        const matched = items.filter((item) => item.value.startsWith(current));
        return matched.length > 0 ? matched : null;
      };
      if (head.length === 0) return pick(SUBCOMMAND_ITEMS);
      if (head[0] === "show" && head.length === 1) return pick(showTargetItems(options));
      if (head[0] === "domain" && head.length === 1)
        return pick([{ value: "new", label: "new", description: "Define a shared domain" }]);
      if (head[0] === "captures" && head.length === 1)
        return pick([
          {
            value: "clear",
            label: "clear",
            description: "Clear active capture records after confirmation",
          },
        ]);
      if (head[0] === "captures" && head.length === 2 && head[1] === "clear")
        return pick([
          {
            value: "archive",
            label: "archive",
            description: "Also clear archived capture records",
          },
        ]);
      return null;
    },
    handler: async (args, ctx) => {
      const parts = args.trim() === "" ? [] : args.trim().split(/\s+/);
      const action = parts[0] ?? "status";
      if (action === "doctor" && parts.length <= 1) {
        await runDoctorCommand(ctx, options);
        return;
      }
      if (action === "search") {
        await runSearchCommand(ctx, options, parts.slice(1));
        return;
      }
      if (action === "captures") {
        await runCapturesCommand(ctx, options, parts.slice(1));
        return;
      }
      options.ensureConfig?.();
      if (action === "feedback") {
        if (parts.length > 2) {
          ctx.ui.notify("Usage: /dual-mem feedback [1-50]", "info");
          return;
        }
        await showFeedback(ctx, options, parts[1]);
        return;
      }
      if (action === "status" && parts.length <= 1) {
        await showStatus(ctx, options);
        return;
      }
      if (action === "status" && parts[1] === "reset" && parts.length === 2) {
        if (options.usage === undefined) {
          ctx.ui.notify("Usage counters are unavailable.", "warning");
          return;
        }
        try {
          await options.usage.reset();
          ctx.ui.notify(`Deleted usage counters: ${options.usage.path}`, "info");
        } catch (error) {
          ctx.ui.notify(
            `Could not reset usage counters: ${error instanceof Error ? error.message : String(error)}`,
            "error",
          );
        }
        return;
      }
      if (action === "refresh" && parts.length <= 1) {
        await options.snapshots.refresh(ctx);
        ctx.ui.notify("Memory snapshot refreshed; it takes effect in the next turn.", "info");
        return;
      }
      if (action === "domains" && parts.length <= 1) {
        await selectSessionDomains(pi, ctx, options);
        return;
      }
      if (action === "show" && parts.length <= 2) {
        const target = parts[1] ?? "all";
        await showEntries(ctx, options, target);
        return;
      }
      if (action === "audit" && parts.length <= 1) {
        await audit(ctx, options);
        return;
      }
      if (action === "log" && parts.length <= 2) {
        await showLog(ctx, options, parts[1]);
        return;
      }
      if (action === "undo" && parts.length <= 1) {
        await undo(ctx, options);
        return;
      }
      if (action === "domain" && parts[1] === "new" && parts.length >= 4) {
        await createDomain(ctx, options, parts[2] ?? "", parts.slice(3).join(" "));
        return;
      }
      if (action === "config" && parts.length <= 1) {
        await openConfigPanel(ctx, options);
        return;
      }
      if (action === "config-fill" && parts.length <= 1) {
        await fillConfigDefaultsCommand(ctx, options);
        return;
      }
      if (action === "memory" && parts.length <= 1) {
        await showMemoryPanel(ctx, options);
        return;
      }
      if (action === "pending" && parts.length <= 1) {
        await showPendingPanel(ctx, options);
        return;
      }
      if (action === "dream-say") {
        const request = parts.slice(1).join(" ").trim();
        if (request === "") {
          ctx.ui.notify("Usage: /dual-mem dream-say <text...>", "info");
          return;
        }
        const requestError = dreamRoundRequestError(request);
        if (requestError !== undefined) {
          ctx.ui.notify(requestError, "warning");
          return;
        }
        const steerOutcome =
          options.dreamSay === undefined ? undefined : await options.dreamSay(ctx, request);
        if (steerOutcome === "steered") {
          ctx.ui.notify("[pi-dual-mem] Message appended to the running dream round.", "info");
          return;
        }
        if (steerOutcome === undefined && options.projectStateStore !== undefined) {
          const projectKey = await resolveProjectKeyForOptions(ctx, options);
          const state =
            projectKey === undefined
              ? undefined
              : await options.projectStateStore.load(projectKey).catch(() => undefined);
          const otherSession = activeDreamSession(state, {
            excludeSessionId: ctx.sessionManager.getSessionId(),
            ...(options.now === undefined ? {} : { now: options.now() }),
            ...(options.dreamStateTtlMs === undefined ? {} : { ttlMs: options.dreamStateTtlMs }),
          });
          if (otherSession !== undefined) {
            ctx.ui.notify(
              `[pi-dual-mem] Dream is running in session ${otherSession}. Run /dual-mem dream-say there, or /dual-mem dream-run to queue a round.`,
              "info",
            );
            return;
          }
        }
        if (options.dream === undefined) {
          ctx.ui.notify("Dream is not configured.", "warning");
          return;
        }
        await options.dream(ctx, { request });
        return;
      }
      if (action === "dream-run") {
        if (options.dream === undefined) {
          ctx.ui.notify("Dream is not configured.", "warning");
          return;
        }
        const request = parts.slice(1).join(" ").trim();
        const requestError = dreamRoundRequestError(request);
        if (requestError !== undefined) {
          ctx.ui.notify(requestError, "warning");
          return;
        }
        await options.dream(ctx, request === "" ? undefined : { request });
        return;
      }
      if (action === "dream-retry" && parts.length <= 1) {
        if (options.dreamRetry === undefined) {
          ctx.ui.notify("Dream is not configured.", "warning");
          return;
        }
        await options.dreamRetry(ctx);
        return;
      }
      if (action === "dream-reset") {
        if (parts.length > 1) {
          ctx.ui.notify("Usage: /dual-mem dream-reset (no arguments)", "info");
          return;
        }
        if (options.dreamReset === undefined) {
          ctx.ui.notify("Dream is not configured.", "warning");
          return;
        }
        await options.dreamReset(ctx);
        return;
      }
      if (action === "dream-view" && parts.length <= 1) {
        await showDreamView(ctx, options);
        return;
      }
      if (action === "quarantine") {
        await handleQuarantine(ctx, options, parts.slice(1));
        return;
      }
      ctx.ui.notify(
        "Usage: /dual-mem status [reset] | /dual-mem show [all|global|self|<domain>] | /dual-mem search <query...> | /dual-mem captures [clear [archive]] | /dual-mem audit | /dual-mem doctor | /dual-mem domains | /dual-mem domain new <name> <description> | /dual-mem config | /dual-mem config-fill | /dual-mem refresh | /dual-mem log [n] | /dual-mem undo | /dual-mem memory | /dual-mem pending | /dual-mem quarantine [list|show|delete] [id] | /dual-mem dream-run [request...] | /dual-mem dream-say <text...> | /dual-mem dream-retry | /dual-mem dream-reset | /dual-mem dream-view | /dual-mem feedback [n]",
        "info",
      );
    },
  });
}

async function selectSessionDomains(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const config = options.ensureConfig?.();
  if (config === undefined) {
    ctx.ui.notify("Domain settings are unavailable; no changes were made.", "warning");
    return;
  }
  const current = readSessionDomains(
    ctx.sessionManager.getBranch(),
    ctx.sessionManager.getSessionId(),
  );
  const items = buildDomainSelectorItems(config, current);
  const selected = await ctx.ui.custom<readonly string[] | null>(
    (_tui, theme, keybindings, done) => new DomainSelector(theme, keybindings, items, done),
  );
  if (selected === null) {
    ctx.ui.notify("Domain selection cancelled; no changes were made.", "info");
    return;
  }
  const active = resolveActiveDomains(config, selected);
  persistSessionDomains(pi, ctx, active);
  await options.onSessionDomainsChanged?.(active, ctx);
  await options.snapshots.refresh(ctx);
  await options.onChanged?.(ctx);
  ctx.ui.notify(
    `Session domains updated: ${active.length === 0 ? "none" : active.join(", ")}. It takes effect in the next turn.`,
    "info",
  );
}

async function createDomain(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  name: string,
  description: string,
): Promise<void> {
  if (options.userConfigPath === undefined) {
    ctx.ui.notify("No user config file is configured; the domain was not created.", "error");
    return;
  }
  const result = await addDomainDefinition({
    name,
    description,
    configPath: options.userConfigPath,
  });
  if (!result.ok) {
    ctx.ui.notify(result.message, "error");
    return;
  }
  const config = options.ensureConfig?.();
  await options.onChanged?.(ctx);
  const lines = [
    `Created domain "${result.value.name}".`,
    `Description: ${result.value.description}`,
    `Config: ${result.value.configPath}`,
    config === undefined
      ? ""
      : `Library: ${join(config.dataDir, "domains", "shared", result.value.name, "entries")}`,
    result.value.backupPath === undefined ? "" : `Backup: ${result.value.backupPath}`,
    "Settings are read at session start: the definition applies after a restart.",
    'Activate it in a project with a "domains" array in that project\'s .pi/pi-dual-mem.json.',
  ].filter((line) => line !== "");
  ctx.ui.notify(lines.join("\n"), "info");
}

async function openConfigPanel(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  if (options.userConfigPath === undefined) {
    ctx.ui.notify("No user config file is configured; the panel was not opened.", "error");
    return;
  }
  const configPath = options.userConfigPath;
  const loaded = await loadConfigDraft(configPath);
  if (!loaded.ok) {
    ctx.ui.notify(loaded.message, "error");
    return;
  }
  let result: ConfigPanelResult;
  try {
    result = await ctx.ui.custom<ConfigPanelResult>(
      (tui, theme, keybindings, done) =>
        new ConfigPanel({
          theme,
          keybindings,
          configPath,
          document: loaded.value.document,
          requestRender: () =>
            (tui as unknown as { requestRender?: () => void } | undefined)?.requestRender?.(),
          save: async (document) => {
            const saved = await saveConfigDraft({ configPath, document });
            if (saved.ok) {
              try {
                options.ensureConfig?.();
                await options.snapshots.refresh(ctx);
                await options.onChanged?.(ctx);
              } catch (error) {
                ctx.ui.notify(
                  `Config saved, but live refresh failed: ${error instanceof Error ? error.message : String(error)}`,
                  "warning",
                );
              }
            }
            return saved;
          },
          done,
        }),
    );
  } catch (error) {
    ctx.ui.notify(
      `Could not open the config panel: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
    return;
  }
  if (result.saved && result.discarded) {
    ctx.ui.notify(
      `Config was saved earlier, but later unsaved changes were discarded: ${configPath}`,
      "info",
    );
    return;
  }
  if (result.saved) {
    const lines = [
      result.changed ? `Saved config: ${configPath}` : `Config already up to date: ${configPath}`,
    ];
    if (result.changed && result.backupPath !== undefined)
      lines.push(`Backup: ${result.backupPath}`);
    ctx.ui.notify(lines.join("\n"), "info");
    return;
  }
  if (result.discarded) ctx.ui.notify("Config changes discarded.", "info");
}

async function fillConfigDefaultsCommand(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  if (options.userConfigPath === undefined) {
    ctx.ui.notify("No user config file is configured; no defaults were written.", "error");
    return;
  }
  const result = await fillConfigDefaults({ configPath: options.userConfigPath });
  if (!result.ok) {
    ctx.ui.notify(result.message, "error");
    return;
  }
  const { configPath, addedKeys, backupPath } = result.value;
  if (addedKeys.length === 0) {
    ctx.ui.notify(`Config already has every default key: ${configPath}`, "info");
    return;
  }
  const lines = [
    `Filled ${addedKeys.length} missing config ${addedKeys.length === 1 ? "key" : "keys"} in ${configPath}.`,
    `Added: ${addedKeys.join(", ")}`,
  ];
  if (backupPath !== undefined) lines.push(`Backup: ${backupPath}`);
  ctx.ui.notify(lines.join("\n"), "info");
}

/** Read-only doctor health check: OK/WARN/FAIL findings with paths and next steps. */
async function runDoctorCommand(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const config = options.loadDoctorConfig?.(ctx.cwd);
  if (config === undefined) {
    ctx.ui.notify("Doctor is unavailable; no data directory is configured.", "warning");
    return;
  }
  const resolved = await resolveCaptureProject(ctx.cwd, {
    projectKey: config.projectKey,
    aliases: config.projectAliases,
  }).catch(() => undefined);
  const projectKey = resolved?.projectKey;
  if (projectKey === undefined) {
    ctx.ui.notify("Doctor is unavailable; could not resolve the project key.", "warning");
    return;
  }
  const report = await runDoctor({
    config,
    projectKey,
    userConfigPath: options.userConfigPath,
    projectConfigPath: join(ctx.cwd, ".pi", "pi-dual-mem.json"),
    now: options.now,
    changeLog: options.changeLog,
    usage: options.usage,
    provenance: options.provenance,
    quarantine: options.quarantine,
    pendingWrites: options.pendingWrites,
    reviewStore: options.reviewStore,
    provisionalStore: options.provisionalStore,
    bundleStore: options.bundleStore,
    captureStore: options.captureStore,
    coordinatorStore: options.coordinatorStore,
    projectStateStore: options.projectStateStore,
    manualRequestStore: options.manualRequestStore,
    scheduleStore: options.scheduleStore,
    sessionEndStore: options.sessionEndStore,
  });
  const level = report.counts.fail > 0 ? "error" : report.counts.warn > 0 ? "warning" : "info";
  ctx.ui.notify(formatDoctorReport(report), level);
}

/** Read-only search over global, active shared domains and this project's self domain. */
async function runSearchCommand(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  queryParts: readonly string[],
): Promise<void> {
  const query = queryParts.join(" ").trim();
  if (query === "") {
    ctx.ui.notify("Usage: /dual-mem search <query...>", "info");
    return;
  }
  const config = options.loadDoctorConfig?.(ctx.cwd);
  if (config === undefined) {
    ctx.ui.notify("Search is unavailable; no data directory is configured.", "warning");
    return;
  }
  const resolved = await resolveCaptureProject(ctx.cwd, {
    projectKey: config.projectKey,
    aliases: config.projectAliases,
  }).catch(() => undefined);
  const projectKey = resolved?.projectKey;
  if (projectKey === undefined) {
    ctx.ui.notify("Search is unavailable; could not resolve the project key.", "warning");
    return;
  }
  const sessionDomains = readSessionDomains(
    ctx.sessionManager.getBranch(),
    ctx.sessionManager.getSessionId(),
  );
  const activeDomains = resolveActiveDomains(config, sessionDomains);
  const result = await searchMemories({ config, projectKey, activeDomains, query });
  const level = result.errors.length === 0 ? "info" : "error";
  ctx.ui.notify(formatMemorySearchReport(result), level);
}

/** Read-only capture view and confirmed clear of this project's capture records. */
async function runCapturesCommand(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  args: readonly string[],
): Promise<void> {
  const usage = "Usage: /dual-mem captures | /dual-mem captures clear [archive]";
  const valid =
    args.length === 0 ||
    (args[0] === "clear" && (args.length === 1 || (args.length === 2 && args[1] === "archive")));
  if (!valid) {
    ctx.ui.notify(usage, "info");
    return;
  }
  const config = options.loadDoctorConfig?.(ctx.cwd);
  if (config === undefined) {
    ctx.ui.notify("Captures are unavailable; no data directory is configured.", "warning");
    return;
  }
  const resolved = await resolveCaptureProject(ctx.cwd, {
    projectKey: config.projectKey,
    aliases: config.projectAliases,
  }).catch(() => undefined);
  const projectKey = resolved?.projectKey;
  if (projectKey === undefined) {
    ctx.ui.notify("Captures are unavailable; could not resolve the project key.", "warning");
    return;
  }
  const store = options.captureStore;
  if (store === undefined) {
    ctx.ui.notify("Captures are unavailable; no capture store is configured.", "warning");
    return;
  }
  if (args.length === 0) {
    let result: CaptureInspectResult;
    try {
      result = await store.inspect(projectKey, {
        window: config.capture?.window ?? DEFAULT_CAPTURE_WINDOW,
      });
    } catch (error) {
      ctx.ui.notify(
        `Cannot view captures: ${error instanceof Error ? error.message : String(error)} Nothing was changed.`,
        "error",
      );
      return;
    }
    ctx.ui.notify(formatCaptureInspectReport(result, projectKey), result.ok ? "info" : "error");
    return;
  }
  const archiveRequested = args[1] === "archive";
  if (ctx.hasUI !== true) {
    ctx.ui.notify(
      "Capture clear requires interactive confirmation; nothing was deleted.",
      "warning",
    );
    return;
  }
  const archiveNote = archiveRequested
    ? `Also delete archived capture records at ${store.archiveDir(projectKey)}.`
    : `Archived capture records at ${store.archiveDir(projectKey)} will be kept.`;
  const confirmed = await ctx.ui.confirm(
    "Clear capture records?",
    `Delete active capture records for project ${projectKey} at ${store.recordsDir(projectKey)}?\n${archiveNote}\nOnly validated .json capture record files are removed; other files and all memory stores stay untouched.`,
  );
  if (!confirmed) {
    ctx.ui.notify("Capture clear cancelled; nothing was deleted.", "info");
    return;
  }
  let result: CaptureClearResult;
  try {
    result = await store.clear(projectKey, {
      archive: archiveRequested,
      sessionId: ctx.sessionManager.getSessionId(),
    });
  } catch (error) {
    ctx.ui.notify(
      `Capture clear failed: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
    return;
  }
  ctx.ui.notify(
    formatCaptureClearReport(result, projectKey, archiveRequested),
    result.ok ? "info" : "error",
  );
}

/** Read-only audit: list entries that look like docs, like history, or like duplicates. */
async function audit(ctx: ExtensionCommandContext, options: MemoryCommandOptions): Promise<void> {
  const config = options.ensureConfig?.();
  const indexLimit = config?.indexCharLimit ?? DEFAULT_INDEX_CHAR_LIMIT;
  const reports = await readLibraryReports(ctx, options);
  const findings: string[] = [];
  const byName = new Map<string, string[]>();
  const now = Date.now();
  const sixMonths = 1000 * 60 * 60 * 24 * 182;
  for (const report of reports) {
    if (report.error !== undefined) {
      findings.push(`(${report.label} unavailable: ${report.error})`);
      continue;
    }
    if (report.indexUsage > indexLimit) {
      findings.push(
        `- [${report.location}] index is ${report.indexUsage - indexLimit} characters over the ${indexLimit}-character limit; merge or delete entries first`,
      );
    } else if (indexCapacity(report.indexUsage, indexLimit).level === "near") {
      findings.push(
        `- [${report.location}] index is near full (${report.indexUsage} / ${indexLimit} characters); consider merging or deleting entries`,
      );
    }
    for (const entry of report.entries) {
      const level = report.provenance?.[entry.name];
      const label = level === undefined ? "" : ` ${provenanceLabel(level)}`;
      const reasons: string[] = [];
      if (/docs[\\/](adr|scope)/.test(entry.body)) {
        reasons.push(
          "cites a docs/adr or docs/scope path; the document is the source, not the memory",
        );
      }
      if (entry.body.length > 2_000) {
        reasons.push(
          `body is ${entry.body.length} characters; long text belongs in a note or a document`,
        );
      }
      const modified = entry.modifiedAt ?? entry.createdAt;
      if (modified !== undefined) {
        const time = Date.parse(modified);
        if (!Number.isNaN(time) && now - time > sixMonths) {
          reasons.push(`last modified ${modified.slice(0, 10)}, older than six months`);
        }
      }
      const key = entry.name.toLowerCase().replace(/\s+/g, " ").trim();
      const siblings = byName.get(key) ?? [];
      siblings.push(`${report.location}: ${entry.name}${label}`);
      byName.set(key, siblings);
      if (reasons.length > 0) {
        findings.push(`- [${report.location}] ${entry.name}${label} — ${reasons.join("; ")}`);
      }
    }
  }
  for (const [, siblings] of byName) {
    const distinct = [...new Set(siblings)];
    if (distinct.length > 1) {
      findings.push(`- same name in several libraries: ${distinct.join(", ")}`);
    }
  }
  const lines = ["pi-dual-mem audit (read-only, nothing was changed)", ""];
  lines.push(
    ...(findings.length === 0
      ? ["No entries look like documentation, history or duplicates."]
      : findings),
  );
  ctx.ui.notify(lines.join("\n"), "info");
}
async function showStatus(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const config = options.ensureConfig?.();
  await options.reconcilePending?.(ctx).catch(() => undefined);
  const indexLimit = config?.indexCharLimit ?? DEFAULT_INDEX_CHAR_LIMIT;
  const descriptionLimit = config?.descriptionCharLimit ?? DEFAULT_DESCRIPTION_CHAR_LIMIT;
  const detected = new Map(
    (config?.detectedDomains ?? []).map((domain) => [domain.name, domain.reason]),
  );
  const reports = await readLibraryReports(ctx, options);
  const snapshot = await options.snapshots.ensure(ctx, { recordUsage: false });
  const lines: string[] = ["pi-dual-mem status", ""];
  const usageEntries = (await options.usage?.read())?.entries ?? {};
  const usageDataDir = config?.dataDir ?? "";
  for (const report of reports) {
    const reason = detected.get(report.location);
    lines.push(reason === undefined ? report.label : `${report.label} (auto: ${reason})`);
    if (report.error !== undefined) {
      lines.push(`  unavailable: ${report.error}`);
      continue;
    }
    lines.push(`  dir: ${report.store.dir}`);
    lines.push(`  entries: ${report.entries.length}`);
    if (report.provenance !== undefined) {
      const counts = provenanceCounts(
        report.entries.map((entry) => report.provenance?.[entry.name] ?? "capture"),
      );
      lines.push(
        `  provenance: manual ${counts.manual} · model ${counts.model} · capture ${counts.capture}`,
      );
    }
    const keys = report.entries.map((entry) =>
      usageKey(usageDataDir, report.store.dir, entry.name),
    );
    let injections = 0;
    let reads = 0;
    let lists = 0;
    let neverRead = 0;
    for (const key of keys) {
      const counters = usageEntries[key];
      const entryInjections = counters?.injections ?? 0;
      const entryReads = counters?.reads ?? 0;
      const entryLists = counters?.lists ?? 0;
      injections += entryInjections;
      reads += entryReads;
      lists += entryLists;
      if (entryReads === 0 && entryLists === 0) neverRead += 1;
    }
    lines.push(
      `  counters: injections ${injections} · reads ${reads} · lists ${lists} · never read ${neverRead}`,
    );
    const indexText = renderEntryIndexBlock(report.entries, descriptionLimit);
    const capacity = indexCapacity(report.indexUsage, indexLimit);
    const overBy = Math.max(0, report.indexUsage - indexLimit);
    const usage = `  index: ${report.indexUsage} / ${indexLimit} characters (${percentOf(report.indexUsage, indexLimit)}%) ≈ ${estimateTokens(indexText)} tokens`;
    if (overBy > 0) {
      lines.push(
        `${usage} — over limit by ${overBy} characters; merge or delete entries first; /dual-mem audit lists candidates`,
      );
    } else if (capacity.level === "full") {
      lines.push(
        `${usage} — full; merge or delete entries first; /dual-mem audit lists candidates`,
      );
    } else if (capacity.level === "near") {
      lines.push(`${usage} — near full; /dual-mem audit lists candidates`);
    } else {
      lines.push(usage);
    }
    if (report.invalid > 0) {
      lines.push(`  invalid files: ${report.invalid}`);
    }
  }
  const pendingList = options.pendingWrites?.list() ?? [];
  const projectKey = await resolveProjectKeyForOptions(ctx, options);
  const pendingSummary = await readPendingSummary(config, projectKey, options.pendingWrites);
  if (options.captureStatus !== undefined) {
    const stats = await options.captureStatus(ctx).catch(() => undefined);
    if (stats !== undefined) {
      lines.push(`  capture: active ${stats.active} · outside window ${stats.outsideWindow}`);
      if (stats.refused > 0) lines.push(`  legacy refused: ${stats.refused}`);
    }
  }
  lines.push(formatPendingSummary(pendingSummary));
  lines.push(...formatPendingDetails(pendingList));
  const pendingBacklogWarning = formatPendingBacklogWarningForCount(
    pendingSummary.total,
    config?.curate?.maxPending ?? DEFAULT_CURATE_MAX_PENDING,
  );
  if (pendingBacklogWarning !== undefined) lines.push(pendingBacklogWarning);
  const snapshotProfile = countSnapshotEntries(snapshot.profile ?? "");
  const snapshotGlobal = countSnapshotEntries(snapshot.global);
  const snapshotDomains = countSnapshotEntries(snapshot.domains ?? snapshot.project ?? "");
  const profileCount = reports.find((report) => report.location === "profile")?.entries.length ?? 0;
  const globalCount = reports.find((report) => report.location === "global")?.entries.length ?? 0;
  const domainCount = reports
    .filter((report) => report.location !== "profile" && report.location !== "global")
    .reduce((sum, report) => sum + report.entries.length, 0);
  lines.push(
    `snapshot: profile ${snapshotProfile} (${Math.max(0, profileCount - snapshotProfile)} behind disk), global ${snapshotGlobal} (${Math.max(0, globalCount - snapshotGlobal)} behind disk), domains ${snapshotDomains} (${Math.max(0, domainCount - snapshotDomains)} behind disk)`,
  );
  const budget = snapshot.budget;
  if (budget !== undefined) {
    lines.push(
      `budget: ${budget.used} / ${budget.limit} characters, hidden ${budget.hidden} entries, over limit by ${budget.overLimitBy} characters`,
    );
    if (budget.unreadable.length > 0) {
      lines.push(`snapshot warnings: ${budget.unreadable.join("; ")}`);
    }
  } else {
    const used =
      (snapshot.profile ?? "").length +
      snapshot.global.length +
      (snapshot.domains ?? snapshot.project ?? "").length;
    lines.push(
      `budget: legacy snapshot (${used} characters; hidden and over-limit state unavailable)`,
    );
  }
  lines.push(
    `usage file: ${options.usage?.path ?? hostScopedPath(config?.dataDir ?? "", "usage", ".json")}`,
  );
  if (options.provenance !== undefined) {
    const provenanceState = await options.provenance.read();
    lines.push(`provenance file: ${provenanceState.path}`);
    if (!provenanceState.ok) {
      lines.push(`provenance unavailable: ${provenanceState.message ?? provenanceState.path}`);
    }
  }
  ctx.ui.notify(lines.join("\n"), "info");
}

async function handleQuarantine(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  parts: readonly string[],
): Promise<void> {
  const store = options.quarantine;
  if (store === undefined) {
    ctx.ui.notify("Quarantine is not configured.", "warning");
    return;
  }
  const subcommand = parts[0] ?? "list";
  if (subcommand === "list" && parts.length <= 1) {
    const listed = await store.list();
    if (!listed.ok) {
      ctx.ui.notify(listed.message, "warning");
      return;
    }
    const lines = [`quarantine: ${listed.records.length}`];
    for (const record of listed.records) {
      lines.push(
        `- ${record.id} · ${record.source} · ${record.rule} · ${record.createdAt} · ${record.preview}`,
      );
    }
    ctx.ui.notify(lines.join("\n"), "info");
    return;
  }
  if (subcommand === "show" && parts.length === 2) {
    const id = parts[1] ?? "";
    const found = await store.get(id);
    if (!found.ok) {
      ctx.ui.notify(found.message, "warning");
      return;
    }
    const record = found.record;
    ctx.ui.notify(
      [
        `quarantine record ${record.id}`,
        `source: ${record.source}`,
        `rule: ${record.rule}`,
        `created: ${record.createdAt}`,
        `original hash: ${record.originalHash}`,
        `preview: ${record.preview}`,
      ].join("\n"),
      "info",
    );
    return;
  }
  if (subcommand === "delete" && parts.length === 2) {
    const id = parts[1] ?? "";
    const removed = await store.delete(id);
    if (!removed.ok) {
      ctx.ui.notify(removed.message, "warning");
      return;
    }
    ctx.ui.notify(`Deleted quarantine record ${id}; entries were not changed.`, "info");
    return;
  }
  ctx.ui.notify(
    "Usage: /dual-mem quarantine | /dual-mem quarantine show <id> | /dual-mem quarantine delete <id>",
    "info",
  );
}

async function showEntries(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  target: string,
): Promise<void> {
  const reports = await readLibraryReports(ctx, options);
  const selected =
    target === "all" ? reports : reports.filter((report) => report.location === target);
  if (selected.length === 0) {
    ctx.ui.notify(
      `Unknown library "${target}". Use all, profile, global, self, or a domain name.`,
      "info",
    );
    return;
  }
  const profileReport = selected.find((report) => report.location === "profile");
  const globalReport = selected.find((report) => report.location === "global");
  const selfReport = selected.find((report) => report.location === "self");
  const sharedReports = selected.filter(
    (report) =>
      report.location !== "profile" && report.location !== "global" && report.location !== "self",
  );
  const config = options.ensureConfig?.();
  const descriptionLimit = config?.descriptionCharLimit ?? DEFAULT_DESCRIPTION_CHAR_LIMIT;
  const dataDir = config?.dataDir ?? selected[0]?.store.dir ?? "";
  const sections: string[] = [];
  if (profileReport !== undefined)
    sections.push(`## profile\n\n${renderReportBody(profileReport, descriptionLimit)}`);
  if (globalReport !== undefined)
    sections.push(`## global\n\n${renderReportBody(globalReport, descriptionLimit)}`);
  if (sharedReports.length > 0) {
    const domains = sharedReports.map(
      (report) => `### ${report.location}\n\n${renderReportBody(report, descriptionLimit)}`,
    );
    sections.push(`## domains/shared\n${domains.join("\n\n")}`);
  }
  if (selfReport !== undefined) {
    const selfPath = relative(dataDir, selfReport.store.dir).replaceAll("\\", "/");
    const heading = renderDomainHeading(SELF_DOMAIN_HEADING, selfPath);
    sections.push(`${heading}\n\n${renderReportBody(selfReport, descriptionLimit)}`);
  }
  const message = [
    `<dual-mem-memory dir="${displayMemoryPath(dataDir)}">`,
    "",
    sections.join("\n\n"),
    "</dual-mem-memory>",
  ].join("\n");
  ctx.ui.notify(message, "info");
}

function renderReportBody(report: LibraryReport, descriptionLimit: number): string {
  if (report.error !== undefined) return `unavailable: ${report.error}`;
  if (report.entries.length === 0) return "(empty)";
  return groupEntryLines(report.entries, descriptionLimit, report.provenance).join("\n");
}

export { displayMemoryPath };

async function showLog(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  rawLimit: string | undefined,
): Promise<void> {
  if (options.changeLog === undefined) {
    ctx.ui.notify("The change log is not configured.", "warning");
    return;
  }
  const limit = rawLimit === undefined ? 10 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit <= 0) {
    ctx.ui.notify("Usage: /dual-mem log [positive integer]", "info");
    return;
  }
  const records = await options.changeLog.recent(limit);
  if (records.length === 0) {
    ctx.ui.notify("No changes recorded.", "info");
    return;
  }
  ctx.ui.notify([...records].reverse().map(formatChange).join("\n"), "info");
}

async function showFeedback(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  rawLimit: string | undefined,
): Promise<void> {
  const limit = rawLimit === undefined ? 10 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    ctx.ui.notify("Usage: /dual-mem feedback [1-50]", "info");
    return;
  }
  let store = options.feedbackStore;
  if (store === undefined) {
    const config = options.ensureConfig?.();
    if (config !== undefined) store = new WorkModeFeedbackStore(config.dataDir);
  }
  if (store === undefined) {
    ctx.ui.notify("Work-mode feedback is unavailable.", "warning");
    return;
  }
  let records: Awaited<ReturnType<WorkModeFeedbackStore["recent"]>>;
  try {
    records = await store.recent(limit);
  } catch (error) {
    ctx.ui.notify(
      `Could not read work-mode feedback: ${error instanceof Error ? error.message : String(error)}`,
      "warning",
    );
    return;
  }
  if (records.length === 0) {
    ctx.ui.notify(`No work-mode feedback recorded yet. File: ${store.path}`, "info");
    return;
  }
  const lines: string[] = [];
  for (const record of records) {
    lines.push(`- ${record.at} · ${record.projectKey} · ${record.model}`);
    for (const complaint of record.complaints) lines.push(`  - ${complaint}`);
  }
  lines.push(`File: ${store.path}`);
  ctx.ui.notify(lines.join("\n"), "info");
}
async function undo(ctx: ExtensionCommandContext, options: MemoryCommandOptions): Promise<void> {
  if (options.changeLog === undefined) {
    ctx.ui.notify("The change log is not configured; nothing was changed.", "warning");
    return;
  }
  const outcome = await undoLastChange(
    options.changeLog,
    { domainStores: options.domainStores, provenance: options.provenance },
    ctx,
  );
  if (outcome.ok) await options.onChanged?.(ctx).catch(() => {});
  ctx.ui.notify(outcome.message, outcome.ok ? "info" : "warning");
}

function isStalePendingResult(details: unknown): boolean {
  return (
    typeof details === "object" &&
    details !== null &&
    (details as { stale?: unknown }).stale === true
  );
}

async function runPendingUnderReviewLock(
  reviewStore: ReviewStore,
  key: string,
  id: string,
  run: () => Promise<PendingActionResult>,
): Promise<PendingActionResult> {
  let runStarted = false;
  try {
    return await reviewStore.withProjectLock(key, async () => {
      runStarted = true;
      return run();
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      message: runStarted
        ? `Pending write ${id} failed: ${detail}`
        : `Pending write ${id} could not acquire the review lock; nothing was changed. ${detail}`,
    };
  }
}

async function confirmPendingWrite(
  options: MemoryCommandOptions,
  ctx: ExtensionCommandContext,
  id: string,
  projectKey?: string,
): Promise<PendingActionResult> {
  if (options.pendingWrites === undefined) {
    return { ok: false, message: "No pending write queue is configured." };
  }
  const queue = options.pendingWrites;
  const known = queue.list().find((item) => item.id === id);
  await options.reconcilePending?.(ctx).catch(() => undefined);
  const peeked = queue.list().find((item) => item.id === id);
  if (peeked === undefined) {
    if (known !== undefined && known.origin === "shared") {
      await options.onChanged?.(ctx).catch(() => undefined);
      return { ok: false, message: new PendingWriteStaleError(id).message };
    }
    return { ok: false, message: `Unknown pending write: ${id}.` };
  }
  const key =
    options.reviewStore !== undefined && peeked.origin === "shared"
      ? (projectKey ?? (await resolveProjectKeyForOptions(ctx, options)))
      : undefined;
  const run = async (): Promise<PendingActionResult> => {
    const pending = queue.take(id);
    if (pending === undefined) {
      if (peeked.origin === "shared") {
        await options.reconcilePending?.(ctx).catch(() => undefined);
        await options.onChanged?.(ctx).catch(() => undefined);
        return { ok: false, message: new PendingWriteStaleError(id).message };
      }
      return { ok: false, message: `Unknown pending write: ${id}.` };
    }
    try {
      const result = await pending.execute();
      const text = result.content.map((part) => part.text).join("\n");
      const stale = result.isError === true && isStalePendingResult(result.details);
      if (result.isError === true && !stale) {
        queue.add(pending);
      }
      if (stale) {
        await options.reconcilePending?.(ctx).catch(() => undefined);
        await options.onChanged?.(ctx).catch(() => undefined);
      }
      if (
        !stale &&
        result.isError !== true &&
        options.reviewStore !== undefined &&
        key !== undefined
      ) {
        const recorded = await options.reviewStore.recordDecision(key, pending.id, {
          outcome: "confirmed",
          at: new Date().toISOString(),
          by: "user",
        });
        if (!recorded.ok && recorded.code !== "E_NO_BUNDLE") {
          return {
            ok: false,
            message: `Pending write ${id} was applied, but recording its review decision failed: ${recorded.message}`,
          };
        }
      }
      return { ok: result.isError !== true, message: text };
    } catch (error) {
      queue.add(pending);
      return {
        ok: false,
        message: `Pending write ${id} failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  };
  if (options.reviewStore !== undefined && key !== undefined) {
    return runPendingUnderReviewLock(options.reviewStore, key, id, run);
  }
  return run();
}

async function resolveProjectKeyForOptions(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<string | undefined> {
  const currentConfig = options.ensureConfig?.();
  const resolved = await resolveCaptureProject(ctx.cwd, {
    projectKey: currentConfig?.projectKey,
    aliases: currentConfig?.projectAliases,
  }).catch(() => undefined);
  return resolved?.projectKey;
}

async function rejectPendingWrite(
  options: MemoryCommandOptions,
  ctx: ExtensionCommandContext,
  id: string,
  rejection?: RejectionInput,
  projectKey?: string,
): Promise<PendingActionResult> {
  if (options.pendingWrites === undefined) {
    return { ok: false, message: "No pending write queue is configured." };
  }
  const queue = options.pendingWrites;
  const known = queue.list().find((item) => item.id === id);
  await options.reconcilePending?.(ctx).catch(() => undefined);
  const peeked = queue.list().find((item) => item.id === id);
  if (peeked === undefined) {
    if (known !== undefined && known.origin === "shared") {
      await options.onChanged?.(ctx).catch(() => undefined);
      return { ok: false, message: new PendingWriteStaleError(id).message };
    }
    return { ok: false, message: `Unknown pending write: ${id}.` };
  }
  const key =
    options.reviewStore !== undefined && peeked.origin === "shared"
      ? (projectKey ?? (await resolveProjectKeyForOptions(ctx, options)))
      : undefined;
  const run = async (): Promise<PendingActionResult> => {
    const pending = queue.reject(id);
    if (pending === undefined) {
      if (peeked.origin === "shared") {
        await options.reconcilePending?.(ctx).catch(() => undefined);
        await options.onChanged?.(ctx).catch(() => undefined);
        return { ok: false, message: new PendingWriteStaleError(id).message };
      }
      return { ok: false, message: `Unknown pending write: ${id}.` };
    }
    try {
      await pending.onReject?.();
    } catch (error) {
      if (error instanceof PendingWriteStaleError) {
        await options.reconcilePending?.(ctx).catch(() => undefined);
        await options.onChanged?.(ctx).catch(() => undefined);
        return { ok: false, message: error.message };
      }
      queue.add(pending);
      return {
        ok: false,
        message: `Pending write ${id} reject hook failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (options.reviewStore !== undefined && key !== undefined) {
      const note = rejection?.note?.trim();
      const recorded = await options.reviewStore.recordDecision(key, pending.id, {
        outcome: "rejected",
        ...(rejection?.code === undefined ? {} : { code: rejection.code }),
        ...(note === undefined || note === "" ? {} : { note }),
        at: new Date().toISOString(),
        by: "user",
      });
      if (!recorded.ok && recorded.code !== "E_NO_BUNDLE") {
        return { ok: false, message: recorded.message };
      }
    }
    return { ok: true, message: `Rejected pending write ${pending.id}; nothing was written.` };
  };
  if (options.reviewStore !== undefined && key !== undefined) {
    return runPendingUnderReviewLock(options.reviewStore, key, id, run);
  }
  return run();
}

async function showDreamView(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const config = options.ensureConfig?.();
  if (config === undefined) {
    ctx.ui.notify("Dream transcripts are unavailable; no data directory is configured.", "warning");
    return;
  }
  const captureProject = await resolveCaptureProject(ctx.cwd, {
    projectKey: config.projectKey,
    aliases: config.projectAliases,
  });
  const listed = await listDreamViewProjects(config.dataDir, {
    currentProjectKey: captureProject.projectKey,
  });
  const refreshMs = Math.max(0, options.dreamViewRefreshMs ?? DEFAULT_DREAM_VIEW_REFRESH_MS);
  await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
    const render = (): void => {
      (tui as unknown as { requestRender?: () => void } | undefined)?.requestRender?.();
    };
    let refresher: DetailRefresher | undefined;
    const lastUsable = new Map<string, DreamViewProjectData>();
    const loadProjectData = async (
      directory: string,
      onPartial?: (data: DreamViewProjectData) => void,
    ) => {
      const result = await loadDreamViewProject(directory, {
        dataDir: config.dataDir,
        ...(options.now === undefined ? {} : { now: options.now() }),
        ...(options.dreamStateTtlMs === undefined ? {} : { stateTtlMs: options.dreamStateTtlMs }),
        ...(onPartial === undefined ? {} : { onPartial }),
      });
      if (result.ok) {
        lastUsable.set(directory, result.data);
        return result;
      }
      if (result.partial !== undefined) {
        lastUsable.set(directory, result.partial);
        return result;
      }
      const previous = lastUsable.get(directory);
      return previous === undefined ? result : { ...result, partial: previous };
    };
    const panel = new DreamViewPanel({
      theme,
      keybindings,
      projects: listed.projects,
      root: listed.root,
      ...(listed.error === undefined ? {} : { error: listed.error }),
      loadProject: (project) =>
        loadProjectData(project.directory, (data) =>
          panel.updateDetail(project, { ok: true, data }),
        ),
      requestRender: render,
      done: () => {
        refresher?.stop();
        done(undefined);
      },
      ...(options.isDreamRunning === undefined ? {} : { isDreamRunning: options.isDreamRunning }),
    });
    // A read-only poll keeps the open panel live while a dream runs; it stops
    // with the panel and only runs in detail view.
    refresher = startDetailRefresher({
      intervalMs: refreshMs,
      isActive: () => !panel.isFinished && panel.currentMode === "detail",
      load: async () => {
        const project = listed.projects[panel.cursor];
        if (project === undefined) return;
        panel.updateDetail(project, await loadProjectData(project.directory));
      },
      unref: true,
    });
    return panel;
  });
}

async function showMemoryPanel(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const descriptionLimit =
    options.ensureConfig?.()?.descriptionCharLimit ?? DEFAULT_DESCRIPTION_CHAR_LIMIT;
  let reports: LibraryReport[] = [];
  const load = async (): Promise<void> => {
    reports = await readLibraryReports(ctx, options);
  };
  await load();
  const libraries = (): MemoryPanelLibrary[] =>
    reports.map((report) => ({
      location: report.location,
      label: report.label,
      entries: report.entries,
      indexUsage: report.indexUsage,
      invalid: report.invalid,
      ...(report.provenance === undefined ? {} : { provenance: report.provenance }),
      ...(report.error === undefined ? {} : { error: report.error }),
    }));
  await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
    const render = (): void => {
      (tui as unknown as { requestRender?: () => void } | undefined)?.requestRender?.();
    };
    return new MemoryPanel({
      theme,
      keybindings,
      getLibraries: libraries,
      descriptionLimit,
      refresh: load,
      requestRender: render,
      done,
      getTerminalRows: () => {
        const rows = (tui as unknown as { terminal?: { rows?: number } } | undefined)?.terminal
          ?.rows;
        return typeof rows === "number" ? rows : undefined;
      },
      deleteEntry: async (location, entry) => {
        const report = reports.find((candidate) => candidate.location === location);
        if (report === undefined) {
          return {
            ok: false,
            message: `The library ${location} is not loaded. Close and reopen /dual-mem memory.`,
          };
        }
        const outcome = await deleteEntryFromStore({
          store: report.store,
          location,
          needle: entry.name,
          ...(options.changeLog === undefined ? {} : { changeLog: options.changeLog }),
          ...(options.provenance === undefined ? {} : { provenance: options.provenance }),
          ...(options.usage === undefined ? {} : { usage: options.usage }),
          onChanged: async () => {
            await options.onChanged?.(ctx).catch(() => {});
          },
        });
        return { ok: outcome.ok, message: outcome.message };
      },
    });
  });
}

async function showPendingPanel(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const pendingWrites = options.pendingWrites;
  if (pendingWrites === undefined) {
    ctx.ui.notify("No pending write queue is configured.", "warning");
    return;
  }
  const currentConfig = options.ensureConfig?.();
  const maxPending = currentConfig?.curate?.maxPending ?? DEFAULT_CURATE_MAX_PENDING;
  const limits = {
    description: currentConfig?.descriptionCharLimit ?? DEFAULT_DESCRIPTION_CHAR_LIMIT,
    content: currentConfig?.entryBodyCharLimit ?? DEFAULT_ENTRY_BODY_CHAR_LIMIT,
  };
  const bundleStore = options.bundleStore;
  let projectKey: string | undefined;
  if (bundleStore !== undefined || options.reviewStore !== undefined) {
    projectKey = await resolveProjectKeyForOptions(ctx, options);
  }
  let bundleEntries: PendingBundleEntry[] = [];
  let reviewEntries: ReviewItem[] = [];
  let meta: PendingMeta | undefined;
  const loadBundles = async (): Promise<void> => {
    let bundleLoadFailed = false;
    if (projectKey === undefined) return;
    if (bundleStore !== undefined) {
      try {
        const listing = await loadPendingBundleReview({
          projectKey,
          bundleStore,
          ...(options.provisionalStore === undefined
            ? {}
            : { provisionalStore: options.provisionalStore }),
          ...(options.quarantine === undefined ? {} : { quarantine: options.quarantine }),
        });
        bundleEntries = [...listing.entries];
        meta = listing.meta;
      } catch (error) {
        bundleLoadFailed = true;
        bundleEntries = [];
        reviewEntries = [];
        meta = {
          ...(meta ?? {}),
          loadError: error instanceof Error ? error.message : String(error),
        };
      }
    }
    if (options.reviewStore !== undefined && !bundleLoadFailed) {
      try {
        const listing = await options.reviewStore.listDetailed(projectKey);
        reviewEntries = [...listing.pending, ...listing.history];
        if (listing.invalid.length > 0) {
          meta = {
            ...(meta ?? {}),
            loadError: `Unreadable review item file(s): ${listing.invalid.map((entry) => entry.path).join(", ")}`,
          };
        }
      } catch (error) {
        reviewEntries = [];
        meta = {
          ...(meta ?? {}),
          loadError: error instanceof Error ? error.message : String(error),
        };
      }
    }
  };
  await options.reconcilePending?.(ctx).catch(() => undefined);
  await loadBundles();
  await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
    const render = (): void => {
      (tui as unknown as { requestRender?: () => void } | undefined)?.requestRender?.();
    };
    const transactionOptions = (): BundleTransactionOptions | undefined => {
      if (
        bundleStore === undefined ||
        projectKey === undefined ||
        options.userConfigPath === undefined
      ) {
        return undefined;
      }
      return {
        ctx,
        projectKey,
        bundleStore,
        userConfigPath: options.userConfigPath,
        domainStores: options.domainStores,
        ...(options.changeLog === undefined ? {} : { changeLog: options.changeLog }),
        onConfigChanged: () => {
          options.ensureConfig?.();
        },
      };
    };
    return new PendingPanel({
      theme,
      keybindings,
      getItems: () => pendingWrites.list(),
      getBundles: () => bundleEntries,
      getReviewItems: () => reviewEntries,
      getMeta: () => meta,
      getTerminalRows: () => {
        const rows = (tui as unknown as { terminal?: { rows?: number } } | undefined)?.terminal
          ?.rows;
        return typeof rows === "number" ? rows : undefined;
      },
      confirm: (item) => confirmPendingWrite(options, ctx, item.id, projectKey),
      reject: (item, rejection) => rejectPendingWrite(options, ctx, item.id, rejection, projectKey),
      confirmReviewItem: async (item) => {
        if (options.reviewStore === undefined || projectKey === undefined) {
          return { ok: false, message: "Review item actions are not configured." };
        }
        if (item.kind === "bundle") {
          return {
            ok: false,
            message: `Bundle ${item.id} has no active proposal bundle to apply; use its bundle entry or reject it.`,
          };
        }
        const activeBefore = options.pendingWrites
          ?.list()
          .find((pending) => pending.id === item.id);
        if (activeBefore !== undefined) {
          return confirmPendingWrite(options, ctx, item.id, projectKey);
        }
        await options.reconcilePending?.(ctx).catch(() => undefined);
        const activeAfter = options.pendingWrites?.list().find((pending) => pending.id === item.id);
        if (activeAfter !== undefined) {
          return confirmPendingWrite(options, ctx, item.id, projectKey);
        }
        return {
          ok: false,
          message: `Review item ${item.id} has no active pending write to apply; nothing was changed.`,
        };
      },
      rejectReviewItem: async (item, rejection) => {
        if (options.reviewStore === undefined || projectKey === undefined) {
          return { ok: false, message: "Review item actions are not configured." };
        }
        const reviewStore = options.reviewStore;
        const reviewKey = projectKey;
        let runStarted = false;
        try {
          return await reviewStore.withProjectLock(reviewKey, async () => {
            runStarted = true;
            let legacyRefused = false;
            if (item.kind !== "bundle" && options.provisionalStore !== undefined) {
              try {
                const legacy = await options.provisionalStore.get(reviewKey, item.id);
                if (legacy !== undefined && legacy.status === "pending") {
                  legacyRefused =
                    (await options.provisionalStore.markRefused(reviewKey, item.id)) !== undefined;
                }
              } catch {
                // Keep the canonical decision path authoritative; legacy cleanup is best effort.
              }
            }
            const note = rejection?.note?.trim();
            const recorded = await reviewStore.recordDecision(reviewKey, item.id, {
              outcome: "rejected",
              ...(rejection?.code === undefined ? {} : { code: rejection.code }),
              ...(note === undefined || note === "" ? {} : { note }),
              at: new Date().toISOString(),
              by: "user",
            });
            if (!recorded.ok) {
              return {
                ok: false,
                message: legacyRefused
                  ? `Legacy candidate ${item.id} was marked refused, but recording its review decision failed: ${recorded.message}`
                  : recorded.message,
              };
            }
            return { ok: true, message: `Rejected review item ${item.id}; nothing was written.` };
          });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          return {
            ok: false,
            message: runStarted
              ? `Review item ${item.id} failed: ${detail}`
              : `Review item ${item.id} could not acquire the review lock; nothing was changed. ${detail}`,
          };
        }
      },
      confirmBundle: async (entry) => {
        const txOptions = transactionOptions();
        if (txOptions === undefined) {
          return {
            ok: false,
            message:
              "Proposal bundle review is unavailable; no bundle store or config path is configured.",
          };
        }
        if (entry.bundle === undefined) {
          return {
            ok: false,
            message: `Bundle ${entry.id} is invalid and cannot be confirmed.`,
            state: "invalid",
          };
        }
        const result = await confirmBundle(txOptions, entry.id);
        if (!result.ok) {
          return { ok: false, message: result.message, state: bundleFailureState(result) };
        }
        const outcome = result.value;
        let message = `Confirmed bundle ${outcome.bundle.id}: applied ${outcome.applied.length} operation(s), ${outcome.changeCount} change(s) recorded${outcome.configChanged ? ", config updated" : ""}.`;
        if (outcome.warnings.length > 0) {
          message += ` Warnings: ${outcome.warnings.join("; ")}`;
        }
        if (outcome.configChanged) {
          try {
            options.ensureConfig?.();
            await options.snapshots.refresh(ctx);
          } catch (error) {
            message += ` Live refresh failed: ${error instanceof Error ? error.message : String(error)}`;
          }
        }
        return { ok: true, message };
      },
      rejectBundle: async (entry, rejection) => {
        const txOptions = transactionOptions();
        if (txOptions === undefined) {
          return {
            ok: false,
            message:
              "Proposal bundle review is unavailable; no bundle store or config path is configured.",
          };
        }
        if (entry.bundle === undefined) {
          return {
            ok: false,
            message: `Bundle ${entry.id} is invalid and cannot be rejected.`,
            state: "invalid",
          };
        }
        const result = await rejectBundle(txOptions, entry.id, rejection);
        if (!result.ok) {
          return { ok: false, message: result.message, state: bundleFailureState(result) };
        }
        return {
          ok: true,
          message: `Rejected bundle ${result.value.id}; nothing was written.`,
        };
      },
      refresh: async () => {
        await options.reconcilePending?.(ctx).catch(() => undefined);
        await loadBundles();
      },
      refreshIntervalMs: Math.max(
        0,
        Math.floor(options.pendingRefreshMs ?? DEFAULT_PENDING_REFRESH_MS),
      ),
      onChanged: async () => {
        await options.reconcilePending?.(ctx).catch(() => undefined);
        await loadBundles();
        await options.onChanged?.(ctx).catch(() => {});
        render();
      },
      requestRender: render,
      done: () => done(undefined),
      maxPending,
      limits,
    });
  });
  const hasPendingBundles =
    bundleEntries.some((entry) => entry.bundle?.status === "pending") ||
    reviewEntries.some((entry) => entry.status === "pending");
  if (pendingWrites.list().length === 0 && !hasPendingBundles) {
    ctx.ui.notify("No pending writes.", "info");
  }
}

async function readLibraryReports(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<LibraryReport[]> {
  let resolved: Awaited<ReturnType<DomainStores["resolveAll"]>>;
  try {
    resolved = await options.domainStores.resolveAll(ctx);
  } catch (error) {
    return [
      {
        location: "global",
        label: "Global memory",
        store: { dir: "" } as EntryStore,
        entries: [],
        indexUsage: 0,
        invalid: 0,
        error: String(error),
      },
    ];
  }
  const config = options.ensureConfig?.();
  const provenance = options.provenance;
  const provenanceState = provenance === undefined ? undefined : await provenance.read();
  const reports: LibraryReport[] = [];
  for (const library of resolved) {
    const label = describeLibrary(
      library.location,
      config?.domainDefinitions[library.location]?.description,
    );
    try {
      const state = await library.store.read();
      const levels: Record<string, ProvenanceLevel> = {};
      if (provenance !== undefined) {
        for (const entry of state.entries) {
          const level = effectiveProvenance(
            provenanceState,
            (dir, name) => provenance.keyFor(dir, name),
            library.store.dir,
            entry.name,
          );
          if (level !== undefined) levels[entry.name] = level;
        }
      }
      reports.push({
        location: library.location,
        label,
        store: library.store,
        entries: state.entries,
        indexUsage: state.indexUsage,
        invalid: state.invalid.length,
        ...(provenance === undefined ? {} : { provenance: levels }),
      });
    } catch (error) {
      reports.push({
        location: library.location,
        label,
        store: library.store,
        entries: [],
        indexUsage: 0,
        invalid: 0,
        error: String(error),
      });
    }
  }
  return reports;
}

function describeLibrary(location: MemoryLocation, description?: string): string {
  if (location === "profile") return "Profile memory";
  if (location === "global") return "Global memory";
  if (location === "self") return "This project (self domain)";
  return description === undefined || description === ""
    ? `Domain ${location}`
    : `Domain ${location} — ${description}`;
}

function formatEntryLine(
  entry: EntryRecord,
  descriptionLimit: number,
  level?: ProvenanceLevel,
): string {
  const label = level === undefined ? "" : ` ${provenanceLabel(level)}`;
  return `- ${indexDetail(entry, descriptionLimit)}${label}`;
}

const SUBCOMMAND_ITEMS: AutocompleteItem[] = [
  {
    value: "status",
    label: "status",
    description: "Per-library characters, tokens and entry counts",
  },
  {
    value: "show",
    label: "show",
    description: "List entries: all | profile | global | self | <domain>",
  },
  {
    value: "domains",
    label: "domains",
    description: "Choose active shared domains for this session",
  },
  { value: "audit", label: "audit", description: "Check stores for inconsistent files" },
  {
    value: "doctor",
    label: "doctor",
    description: "Read-only health check: OK/WARN/FAIL findings with next steps",
  },
  {
    value: "search",
    label: "search",
    description: "Read-only search of global, active shared and self entries",
  },
  {
    value: "captures",
    label: "captures",
    description: "Read-only capture view: captures | captures clear [archive]",
  },
  { value: "refresh", label: "refresh", description: "Rebuild the injected snapshot now" },
  { value: "log", label: "log", description: "Recent change-log records" },
  { value: "undo", label: "undo", description: "Undo the latest change in this workspace" },
  {
    value: "memory",
    label: "memory",
    description: "Browse and delete memories in an interactive panel",
  },
  {
    value: "pending",
    label: "pending",
    description: "Review pending writes in an interactive panel",
  },
  {
    value: "dream-run",
    label: "dream-run",
    description: "Run one manual dream cycle [request...]: report and pending candidates",
  },
  {
    value: "dream-say",
    label: "dream-say",
    description:
      "Append a message to the running dream; start a round with it when none is running",
  },
  {
    value: "dream-retry",
    label: "dream-retry",
    description: "Retry the last failed dream for this project",
  },
  {
    value: "dream-reset",
    label: "dream-reset",
    description:
      "Start a clean dream conversation for this project without a handoff; refuses while a dream run is active",
  },
  {
    value: "dream-view",
    label: "dream-view",
    description: "Browse durable dream transcripts read-only",
  },
  {
    value: "domain",
    label: "domain",
    description: "Manage domains: domain new <name> <description>",
  },
  {
    value: "config",
    label: "config",
    description: "Open the config panel",
  },
  {
    value: "config-fill",
    label: "config-fill",
    description: "Fill missing default values into the user config",
  },
  {
    value: "quarantine",
    label: "quarantine",
    description: "Review quarantined candidates: list | show <id> | delete <id>",
  },
  {
    value: "feedback",
    label: "feedback",
    description: "Read recent dream work-mode feedback",
  },
];
function showTargetItems(options: MemoryCommandOptions): AutocompleteItem[] {
  const config = options.ensureConfig?.();
  const names = Object.keys(config?.domainDefinitions ?? {});
  return [
    { value: "all", label: "all", description: "Every library" },
    { value: "profile", label: "profile", description: "Profile memory" },
    { value: "global", label: "global", description: "Global memory" },
    { value: "self", label: "self", description: "This project's self domain" },
    ...names.map((name) => ({ value: name, label: name, description: "Shared domain" })),
  ];
}

/** Entries grouped under a `type:` heading, a blank line between groups. */
function groupEntryLines(
  entries: readonly EntryRecord[],
  descriptionLimit: number,
  provenance?: Readonly<Record<string, ProvenanceLevel>>,
): string[] {
  const lines: string[] = [];
  let current: string | undefined;
  for (const entry of entries) {
    if (entry.type !== current) {
      if (current !== undefined) lines.push("");
      lines.push(`${entry.type}:`);
      current = entry.type;
    }
    lines.push(formatEntryLine(entry, descriptionLimit, provenance?.[entry.name]));
  }
  return lines;
}

function formatChange(record: ChangeRecord): string {
  const from =
    record.scope === "global"
      ? "global"
      : record.scope === "profile"
        ? "profile"
        : (record.domain ?? "self");
  const to =
    record.targetScope === undefined
      ? undefined
      : record.targetScope === "profile"
        ? "profile"
        : record.targetScope === "global"
          ? "global"
          : (record.targetDomain ?? "self");
  const scope = to === undefined ? from : `${from}→${to}`;
  const name = record.name === undefined ? "" : ` ${record.name}`;
  const undo = record.undoneId === undefined ? "" : ` (undo of ${record.undoneId})`;
  return `${formatDate(record.timestamp) ?? record.timestamp} ${scope} ${record.operation}${name}${undo}`;
}

function percentOf(usage: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.min(100, Math.round((usage / limit) * 100));
}
function estimateTokens(text: string): number {
  let cjk = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    )
      cjk += 1;
  }
  return Math.round(cjk + (text.length - cjk) / 4);
}
function countSnapshotEntries(section: string): number {
  return section
    .split("\n")
    .filter((line) => line.startsWith("- ") && !/^-\s+\(\d+ older entries hidden/.test(line))
    .length;
}
