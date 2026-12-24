/**
 * Quarantine listing, inspection and deletion handler for `/dual-mem quarantine`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { MemoryCommandOptions } from "./memory-options.js";

export async function handleQuarantine(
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
