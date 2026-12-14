/**
 * `/dual-mem` command: status, show, refresh, log, undo and confirm. Status is
 * the human-facing view of both stores; show prints entries with their sidecar
 * timestamps; the write commands expose the append-only change history.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { ChangeLog, ChangeRecord } from "../changes.js";
import { formatEntry, type MemoryEntry, sortEntriesForInjection } from "../memory.js";
import type { PendingWrites } from "../pending.js";
import type { ProjectStoreResolver } from "../project-store.js";
import type { SnapshotService } from "../snapshot.js";
import type { MemoryReadState, MemoryStore } from "../store.js";
import { undoLastChange } from "../undo.js";

export interface MemoryCommandOptions {
  readonly globalStore: MemoryStore;
  readonly projectResolver: ProjectStoreResolver;
  readonly snapshots: SnapshotService;
  readonly changeLog?: ChangeLog;
  readonly pendingWrites?: PendingWrites;
  readonly onChanged?: (ctx: ExtensionCommandContext) => Promise<void>;
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => void;
}

interface StoreReport {
  readonly label: "Global memory" | "Project memory";
  readonly store: MemoryStore;
  readonly state?: MemoryReadState;
  readonly error?: string;
}

export function registerMemoryCommand(pi: ExtensionAPI, options: MemoryCommandOptions): void {
  pi.registerCommand("dual-mem", {
    description:
      "Show dual-layer memory status, entries, refresh, log, undo, or confirm a pending write",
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
        const target = parts[1] ?? "both";
        if (target !== "global" && target !== "project" && target !== "both") {
          ctx.ui.notify("Usage: /dual-mem show [global|project]", "info");
          return;
        }
        await showEntries(ctx, options, target);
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
      if (action === "confirm" && parts.length === 2) {
        await confirm(ctx, options, parts[1] ?? "");
        return;
      }
      ctx.ui.notify(
        "Usage: /dual-mem status | /dual-mem show [global|project] | /dual-mem refresh | /dual-mem log [n] | /dual-mem undo | /dual-mem confirm <id>",
        "info",
      );
    },
  });
}

async function showStatus(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const reports: StoreReport[] = [await readStoreReport("Global memory", options.globalStore)];
  try {
    const resolved = await options.projectResolver.resolve(ctx.cwd);
    reports.push(await readStoreReport("Project memory", resolved.store));
  } catch (error) {
    reports.push({
      label: "Project memory",
      store: options.globalStore,
      error: `Cannot resolve project path: ${String(error)}`,
    });
  }

  const snapshot = await options.snapshots.ensure(ctx);
  const snapshotGlobal = countSnapshotEntries(snapshot.global);
  const snapshotProject = countSnapshotEntries(snapshot.domains ?? snapshot.project ?? "");
  const lines: string[] = ["pi-dual-mem status", ""];
  for (const report of reports) {
    lines.push(report.label);
    if (report.error !== undefined) {
      lines.push(`  unavailable: ${report.error}`);
      continue;
    }
    const state = report.state;
    if (state === undefined) continue;
    const percentage =
      state.charLimit === 0 ? 0 : Math.round((state.usage / state.charLimit) * 1000) / 10;
    lines.push(`  file: ${state.path}`);
    lines.push(`  entries: ${state.entries.length}`);
    lines.push(`  usage: ${state.usage}/${state.charLimit} characters (${percentage}%)`);
    lines.push(`  backup: ${state.backupPath}`);
    if (state.invalid.length > 0) {
      lines.push(`  invalid lines: ${state.invalid.length}`);
      for (const invalid of state.invalid) {
        lines.push(`    line ${invalid.line}: ${invalid.reason} — ${invalid.text}`);
      }
    }
  }

  const globalState = reports[0]?.state;
  const projectState = reports[1]?.state;
  if (globalState !== undefined) {
    lines.push(
      `snapshot: global ${snapshotGlobal} entries (${Math.max(0, globalState.entries.length - snapshotGlobal)} behind disk)`,
    );
  }
  if (projectState !== undefined) {
    lines.push(
      `snapshot: project ${snapshotProject} entries (${Math.max(0, projectState.entries.length - snapshotProject)} behind disk)`,
    );
  }
  ctx.ui.notify(lines.join("\n"), "info");
}

async function showEntries(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  target: "global" | "project" | "both",
): Promise<void> {
  const reports: StoreReport[] = [];
  if (target === "global" || target === "both") {
    reports.push(await readStoreReport("Global memory", options.globalStore));
  }
  if (target === "project" || target === "both") {
    try {
      const resolved = await options.projectResolver.resolve(ctx.cwd);
      reports.push(await readStoreReport("Project memory", resolved.store));
    } catch (error) {
      reports.push({
        label: "Project memory",
        store: options.globalStore,
        error: `Cannot resolve project path: ${String(error)}`,
      });
    }
  }

  const lines: string[] = [];
  for (const report of reports) {
    if (lines.length > 0) lines.push("");
    lines.push(`${report.label} (${report.state?.path ?? "unavailable"})`);
    if (report.error !== undefined) {
      lines.push(`unavailable: ${report.error}`);
      continue;
    }
    const entries = report.state?.entries ?? [];
    if (entries.length === 0) {
      lines.push("(empty)");
      continue;
    }
    lines.push(...formatEntries(entries));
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
    {
      globalStore: options.globalStore,
      resolveProjectStore: async (commandCtx) => {
        try {
          return (await options.projectResolver.resolve(commandCtx.cwd)).store;
        } catch {
          return undefined;
        }
      },
    },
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

async function readStoreReport(
  label: StoreReport["label"],
  store: MemoryStore,
): Promise<StoreReport> {
  try {
    return { label, store, state: await store.read() };
  } catch (error) {
    return { label, store, error: String(error) };
  }
}

function formatEntries(entries: readonly MemoryEntry[]): string[] {
  return sortEntriesForInjection(entries).map((entry) => {
    const created = formatDate(entry.createdAt) ?? "unknown";
    const updated = formatDate(entry.updatedAt) ?? "unknown";
    return `${formatEntry(entry)}  · created ${created} · updated ${updated}`;
  });
}

function formatChange(record: ChangeRecord): string {
  const scope =
    record.operation === "move" && record.targetScope !== undefined
      ? `${record.scope}→${record.targetScope}`
      : record.scope;
  const oldText = record.oldContent ?? "(none)";
  const newText = record.newContent ?? "(deleted)";
  const undo = record.undoneId === undefined ? "" : ` (undo of ${record.undoneId})`;
  return `${formatDate(record.timestamp) ?? record.timestamp} ${scope} ${record.operation}${undo}\n  ${shorten(oldText)} → ${shorten(newText)}`;
}

function shorten(text: string): string {
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

function formatDate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString().slice(0, 16).replace("T", " ");
}

function countSnapshotEntries(section: string): number {
  return section.split("\n").filter((line) => line.startsWith("- [")).length;
}
