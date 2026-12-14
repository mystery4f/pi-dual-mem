/**
 * `/dual-mem` command: status, show, domain new, refresh, log, undo and confirm.
 * the human-facing view of every memory library; show prints one library's
 * entries with their sidecar timestamps; the write commands expose the
 * append-only change history.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { ChangeLog, ChangeRecord } from "../changes.js";
import { DEFAULT_INDEX_CHAR_LIMIT, type DualMemConfig } from "../config.js";
import { addDomainDefinition } from "../config-writer.js";
import type { DomainStores, MemoryLocation } from "../domain-stores.js";
import { type EntryRecord, indexLine } from "../entry-file.js";
import type { EntryStore } from "../entry-store.js";
import type { PendingWrites } from "../pending.js";
import type { SnapshotService } from "../snapshot.js";
import { undoLastChange } from "../undo.js";

export interface MemoryCommandOptions {
  readonly domainStores: DomainStores;
  readonly snapshots: SnapshotService;
  readonly changeLog?: ChangeLog;
  readonly pendingWrites?: PendingWrites;
  readonly onChanged?: (ctx: ExtensionCommandContext) => Promise<void>;
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => DualMemConfig;
  /** The user config file `/dual-mem domain new` writes to. */
  readonly userConfigPath?: string;
}

interface LibraryReport {
  readonly location: MemoryLocation;
  readonly label: string;
  readonly store: EntryStore;
  readonly entries: readonly EntryRecord[];
  readonly indexUsage: number;
  readonly invalid: number;
  readonly error?: string;
}

export function registerMemoryCommand(pi: ExtensionAPI, options: MemoryCommandOptions): void {
  pi.registerCommand("dual-mem", {
    description:
      "Show domain memory status, entries, refresh, log, undo, or confirm a pending write",
    handler: async (args, ctx) => {
      options.ensureConfig?.();
      const parts = args.trim() === "" ? [] : args.trim().split(/\s+/);
      const action = parts[0] ?? "status";
      if (action === "status" && parts.length <= 1) {
        await showStatus(ctx, options);
        return;
      }
      if (action === "refresh" && parts.length <= 1) {
        await options.snapshots.refresh(ctx);
        ctx.ui.notify("Memory snapshot refreshed; it takes effect in the next turn.", "info");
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
      if (action === "confirm" && parts.length === 2) {
        await confirm(ctx, options, parts[1] ?? "");
        return;
      }
      ctx.ui.notify(
        "Usage: /dual-mem status | /dual-mem show [all|global|self|<domain>] | /dual-mem audit | /dual-mem domain new <name> <description> | /dual-mem refresh | /dual-mem log [n] | /dual-mem undo | /dual-mem confirm <id>",
        "info",
      );
    },
  });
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

/** Read-only audit: list entries that look like docs, like history, or like duplicates. */
async function audit(ctx: ExtensionCommandContext, options: MemoryCommandOptions): Promise<void> {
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
    for (const entry of report.entries) {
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
      siblings.push(`${report.location}: ${entry.name}`);
      byName.set(key, siblings);
      if (reasons.length > 0) {
        findings.push(`- [${report.location}] ${entry.name} — ${reasons.join("; ")}`);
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
  const indexLimit = config?.indexCharLimit ?? DEFAULT_INDEX_CHAR_LIMIT;
  const reports = await readLibraryReports(ctx, options);
  const snapshot = await options.snapshots.ensure(ctx);
  const lines: string[] = ["pi-dual-mem status", ""];
  for (const report of reports) {
    lines.push(report.label);
    if (report.error !== undefined) {
      lines.push(`  unavailable: ${report.error}`);
      continue;
    }
    lines.push(`  dir: ${report.store.dir}`);
    lines.push(`  entries: ${report.entries.length}`);
    lines.push(
      `  index: ${report.indexUsage} / ${indexLimit} characters (${percentOf(report.indexUsage, indexLimit)}%)`,
    );
    lines.push(`  backup: ${report.store.dir}.bak`);
    if (report.invalid > 0) {
      lines.push(`  invalid files: ${report.invalid}`);
    }
  }
  const snapshotGlobal = countSnapshotEntries(snapshot.global);
  const snapshotDomains = countSnapshotEntries(snapshot.domains ?? snapshot.project ?? "");
  const globalCount = reports[0]?.entries.length ?? 0;
  const domainCount = reports.slice(1).reduce((sum, report) => sum + report.entries.length, 0);
  lines.push(
    `snapshot: global ${snapshotGlobal} (${Math.max(0, globalCount - snapshotGlobal)} behind disk), domains ${snapshotDomains} (${Math.max(0, domainCount - snapshotDomains)} behind disk)`,
  );
  ctx.ui.notify(lines.join("\n"), "info");
}

async function showEntries(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  target: string,
): Promise<void> {
  const reports = await readLibraryReports(ctx, options);
  const selected =
    target === "all"
      ? reports
      : reports.filter((report) =>
          target === "global" ? report.location === "global" : report.location === target,
        );
  if (selected.length === 0) {
    ctx.ui.notify(`Unknown library "${target}". Use all, global, self, or a domain name.`, "info");
    return;
  }
  const lines: string[] = [];
  for (const report of selected) {
    if (lines.length > 0) lines.push("");
    lines.push(`${report.label} (${report.store.dir})`);
    if (report.error !== undefined) {
      lines.push(`unavailable: ${report.error}`);
      continue;
    }
    if (report.entries.length === 0) {
      lines.push("(empty)");
      continue;
    }
    lines.push(...report.entries.map(formatEntryLine));
  }
  ctx.ui.notify(lines.join("\n"), "info");
}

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

async function undo(ctx: ExtensionCommandContext, options: MemoryCommandOptions): Promise<void> {
  if (options.changeLog === undefined) {
    ctx.ui.notify("The change log is not configured; nothing was changed.", "warning");
    return;
  }
  const outcome = await undoLastChange(
    options.changeLog,
    { domainStores: options.domainStores },
    ctx,
  );
  if (outcome.ok) await options.onChanged?.(ctx).catch(() => {});
  ctx.ui.notify(outcome.message, outcome.ok ? "info" : "warning");
}

async function confirm(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  id: string,
): Promise<void> {
  if (options.pendingWrites === undefined) {
    ctx.ui.notify("No pending write queue is configured.", "warning");
    return;
  }
  const pending = options.pendingWrites.take(id);
  if (pending === undefined) {
    ctx.ui.notify(`Unknown pending write: ${id}.`, "warning");
    return;
  }
  const result = await pending.execute();
  const text = result.content.map((part) => part.text).join("\n");
  ctx.ui.notify(text, result.isError === true ? "error" : "info");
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
  const reports: LibraryReport[] = [];
  for (const library of resolved) {
    const label = describeLibrary(library.location);
    try {
      const state = await library.store.read();
      reports.push({
        location: library.location,
        label,
        store: library.store,
        entries: state.entries,
        indexUsage: state.indexUsage,
        invalid: state.invalid.length,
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

function describeLibrary(location: MemoryLocation): string {
  if (location === "global") return "Global memory";
  if (location === "self") return "This project (self domain)";
  return `Domain ${location}`;
}

function formatEntryLine(entry: EntryRecord): string {
  const created = formatDate(entry.createdAt) ?? "unknown";
  const updated = formatDate(entry.modifiedAt) ?? created;
  return `${indexLine(entry)}  · created ${created} · updated ${updated}`;
}

function formatChange(record: ChangeRecord): string {
  const from = record.scope === "global" ? "global" : (record.domain ?? "self");
  const to =
    record.targetScope === undefined
      ? undefined
      : record.targetScope === "global"
        ? "global"
        : (record.targetDomain ?? "self");
  const scope = to === undefined ? from : `${from}→${to}`;
  const name = record.name === undefined ? "" : ` ${record.name}`;
  const undo = record.undoneId === undefined ? "" : ` (undo of ${record.undoneId})`;
  return `${formatDate(record.timestamp) ?? record.timestamp} ${scope} ${record.operation}${name}${undo}`;
}

function formatDate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString().slice(0, 16).replace("T", " ");
}

function percentOf(usage: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.min(100, Math.round((usage / limit) * 100));
}
function countSnapshotEntries(section: string): number {
  return section.split("\n").filter((line) => line.startsWith("- [")).length;
}
