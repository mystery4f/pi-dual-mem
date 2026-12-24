/**
 * Work-mode feedback ledger view for `/dual-mem feedback`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { WorkModeFeedbackStore } from "../work-mode-feedback.js";
import { parseFeedbackLimit } from "./memory-grammar.js";
import type { MemoryCommandOptions } from "./memory-options.js";

export async function showFeedback(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  rawLimit: string | undefined,
): Promise<void> {
  const limit = parseFeedbackLimit(rawLimit);
  if (limit === undefined) {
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
