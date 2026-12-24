/**
 * Entry browsing, memory panel, change-log and undo handlers for `/dual-mem`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { DEFAULT_DESCRIPTION_CHAR_LIMIT } from "../config.js";
import { deleteEntryFromStore } from "../entry-delete.js";
import { memorySections, renderSectionsForPrompt } from "../injection.js";
import { MemoryPanel, type MemoryPanelLibrary } from "../ui/memory-panel.js";
import { undoLastChange } from "../undo.js";
import { formatChange, pickDomainsSection } from "./memory-format.js";
import { isKnownShowTarget, parseLogLimit } from "./memory-grammar.js";
import { type LibraryReport, readLibraryReports } from "./memory-libraries.js";
import type { MemoryCommandOptions } from "./memory-options.js";

export async function showEntries(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  target: string,
): Promise<void> {
  const config = options.ensureConfig?.();
  const domainNames = Object.keys(config?.domainDefinitions ?? {});
  if (!isKnownShowTarget(target, domainNames)) {
    ctx.ui.notify(
      `Unknown library "${target}". Use all, profile, global, self, or a domain name.`,
      "info",
    );
    return;
  }
  const snapshot =
    options.snapshots.getCurrent() ?? (await options.snapshots.ensure(ctx, { recordUsage: false }));
  const sections = memorySections(snapshot);
  const message = renderSectionsForPrompt({
    "dual-mem-profile":
      target === "all" || target === "profile" ? sections["dual-mem-profile"] : "",
    "dual-mem-global": target === "all" || target === "global" ? sections["dual-mem-global"] : "",
    "dual-mem-domains": pickDomainsSection(sections["dual-mem-domains"], target),
    "dual-mem-guidance": "",
  });
  ctx.ui.notify(message, "info");
}

export async function showLog(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  rawLimit: string | undefined,
): Promise<void> {
  if (options.changeLog === undefined) {
    ctx.ui.notify("The change log is not configured.", "warning");
    return;
  }
  const limit = parseLogLimit(rawLimit);
  if (limit === undefined) {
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

export async function undo(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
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

export async function showMemoryPanel(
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
