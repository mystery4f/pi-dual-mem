/**
 * Trash listing, restore and purge confirmation handler for
 * `/dual-mem trash [list|restore <name>|purge]` (ADR-0111). Scans every
 * currently resolved library: profile, global, active shared domains and self.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { parseEntryFile } from "../entry-file.js";
import { listTrash, purgeTrash, restoreTrash, trashDirFor } from "../trash.js";
import { describeLibrary } from "./memory-libraries.js";
import type { MemoryCommandOptions } from "./memory-options.js";

const TRASH_USAGE = "Usage: /dual-mem trash [list|restore <name>|purge]";

interface TrashLibrary {
  readonly location: string;
  readonly label: string;
  readonly entriesDir: string;
}

async function trashLibraries(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<TrashLibrary[]> {
  const config = options.ensureConfig?.();
  const resolved = await options.domainStores.resolveAll(ctx);
  return resolved.map(({ location, store }) => ({
    location,
    entriesDir: store.dir,
    label: describeLibrary(location, config?.domainDefinitions[location]?.description),
  }));
}

async function trashedEntryName(entriesDir: string, file: string): Promise<string | undefined> {
  try {
    const raw = await readFile(join(trashDirFor(entriesDir), file), "utf8");
    const parsed = parseEntryFile(raw, file);
    return "entry" in parsed ? parsed.entry.name : undefined;
  } catch {
    return undefined;
  }
}

async function listTrashCommand(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  let libraries: TrashLibrary[];
  try {
    libraries = await trashLibraries(ctx, options);
  } catch (error) {
    ctx.ui.notify(
      `Trash is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      "warning",
    );
    return;
  }
  const lines: string[] = [];
  let total = 0;
  for (const library of libraries) {
    let files: string[];
    try {
      files = await listTrash(library.entriesDir);
    } catch (error) {
      lines.push(
        `- ${library.label}: unreadable trash (${error instanceof Error ? error.message : String(error)})`,
      );
      continue;
    }
    for (const file of files) {
      total += 1;
      const name = await trashedEntryName(library.entriesDir, file);
      lines.push(`- ${library.label}: ${file}${name === undefined ? "" : ` — ${name}`}`);
    }
  }
  if (total === 0) {
    ctx.ui.notify(
      lines.length === 0 ? "Trash is empty across all libraries." : lines.join("\n"),
      lines.length === 0 ? "info" : "warning",
    );
    return;
  }
  lines.unshift(`Trash: ${total} ${total === 1 ? "entry" : "entries"} across all libraries`);
  lines.push(
    "Restore with /dual-mem trash restore <name>; permanently delete all with /dual-mem trash purge.",
  );
  ctx.ui.notify(lines.join("\n"), "info");
}

async function restoreTrashCommand(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  args: readonly string[],
): Promise<void> {
  const needle = args.join(" ").trim();
  if (needle === "") {
    ctx.ui.notify(TRASH_USAGE, "info");
    return;
  }
  let libraries: TrashLibrary[];
  try {
    libraries = await trashLibraries(ctx, options);
  } catch (error) {
    ctx.ui.notify(
      `Trash is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      "warning",
    );
    return;
  }
  const matches: { library: TrashLibrary; file: string; name?: string }[] = [];
  for (const library of libraries) {
    let files: string[];
    try {
      files = await listTrash(library.entriesDir);
    } catch {
      continue;
    }
    for (const file of files) {
      const name = await trashedEntryName(library.entriesDir, file);
      if (file === needle || file === `${needle}.md` || (name !== undefined && name === needle)) {
        matches.push({ library, file, ...(name === undefined ? {} : { name }) });
      }
    }
  }
  if (matches.length === 0) {
    ctx.ui.notify(`No trashed entry matches "${needle}". Nothing was restored.`, "warning");
    return;
  }
  if (matches.length > 1) {
    const choices = matches.map(
      (match) =>
        `- ${match.library.label}: ${match.file}${match.name === undefined ? "" : ` — ${match.name}`}`,
    );
    ctx.ui.notify(
      `"${needle}" matches ${matches.length} trashed entries. Pass one exact trash file name:\n${choices.join("\n")}`,
      "warning",
    );
    return;
  }
  const match = matches[0];
  if (match === undefined) return;
  const outcome = await restoreTrash(match.library.entriesDir, match.file);
  if (!outcome.ok) {
    ctx.ui.notify(outcome.message, "warning");
    return;
  }
  await options.onChanged?.(ctx).catch(() => {});
  ctx.ui.notify(outcome.value.message, "info");
}

async function purgeTrashCommand(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  let libraries: TrashLibrary[];
  try {
    libraries = await trashLibraries(ctx, options);
  } catch (error) {
    ctx.ui.notify(
      `Trash is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      "warning",
    );
    return;
  }
  const planned: { library: TrashLibrary; files: string[] }[] = [];
  let total = 0;
  for (const library of libraries) {
    let files: string[];
    try {
      files = await listTrash(library.entriesDir);
    } catch {
      continue;
    }
    if (files.length === 0) continue;
    planned.push({ library, files });
    total += files.length;
  }
  if (total === 0) {
    ctx.ui.notify("Trash is already empty; nothing was deleted.", "info");
    return;
  }
  if (ctx.hasUI !== true) {
    ctx.ui.notify("Trash purge requires interactive confirmation; nothing was deleted.", "warning");
    return;
  }
  const locations = planned
    .map(({ library, files }) => `${library.label} (${files.length})`)
    .join(", ");
  const confirmed = await ctx.ui.confirm(
    "Purge trash?",
    `Permanently delete ${total} trashed ${total === 1 ? "entry" : "entries"} from ${locations}? Trashed entries are not injected; purging cannot be undone.`,
  );
  if (!confirmed) {
    ctx.ui.notify("Trash purge cancelled; nothing was deleted.", "info");
    return;
  }
  let removed = 0;
  const errors: string[] = [];
  for (const { library } of planned) {
    const outcome = await purgeTrash(library.entriesDir);
    if (outcome.ok) removed += outcome.value.removed;
    else errors.push(`${library.label}: ${outcome.message}`);
  }
  if (errors.length > 0) {
    ctx.ui.notify(
      `Purged ${removed} trashed ${removed === 1 ? "entry" : "entries"}; some libraries failed: ${errors.join("; ")}`,
      "warning",
    );
    return;
  }
  ctx.ui.notify(`Purged ${removed} trashed ${removed === 1 ? "entry" : "entries"}.`, "info");
}

export async function handleTrash(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  parts: readonly string[],
): Promise<void> {
  const subcommand = parts[0] ?? "list";
  if (subcommand === "list" && parts.length <= 1) {
    await listTrashCommand(ctx, options);
    return;
  }
  if (subcommand === "restore" && parts.length >= 2) {
    await restoreTrashCommand(ctx, options, parts.slice(1));
    return;
  }
  if (subcommand === "purge" && parts.length <= 1) {
    await purgeTrashCommand(ctx, options);
    return;
  }
  ctx.ui.notify(TRASH_USAGE, "info");
}
