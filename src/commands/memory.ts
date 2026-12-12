/**
 * `/memory` command: status and show. Status is the human-facing view of both
 * stores, including invalid lines and how far the session snapshot lags the
 * files on disk; show prints the entries themselves.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { formatEntry, type MemoryEntry, sortEntriesForInjection } from "../memory.js";
import type { ProjectStoreResolver } from "../project-store.js";
import type { SnapshotService } from "../snapshot.js";
import type { MemoryReadState, MemoryStore } from "../store.js";

export interface MemoryCommandOptions {
  readonly globalStore: MemoryStore;
  readonly projectResolver: ProjectStoreResolver;
  readonly snapshots: SnapshotService;
}

interface StoreReport {
  readonly label: "Global memory" | "Project memory";
  readonly store: MemoryStore;
  readonly state?: MemoryReadState;
  readonly error?: string;
}

export function registerMemoryCommand(pi: ExtensionAPI, options: MemoryCommandOptions): void {
  pi.registerCommand("memory", {
    description: "Show dual-layer memory status, entries, or refresh the snapshot",
    handler: async (args, ctx) => {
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
          ctx.ui.notify("Usage: /memory show [global|project]", "info");
          return;
        }
        await showEntries(ctx, options, target);
        return;
      }
      ctx.ui.notify(
        "Usage: /memory status | /memory show [global|project] | /memory refresh",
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
  const snapshotProject = countSnapshotEntries(snapshot.project);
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
  return sortEntriesForInjection(entries).map((entry) => formatEntry(entry));
}

function countSnapshotEntries(section: string): number {
  return section.split("\n").filter((line) => line.startsWith("- [")).length;
}
