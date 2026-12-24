/**
 * Read-only capture view and confirmed clear handler for `/dual-mem captures`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { resolveCaptureProject } from "../capture-observation.js";
import { formatCaptureClearReport, formatCaptureInspectReport } from "../capture-report.js";
import type { CaptureClearResult, CaptureInspectResult } from "../capture-store.js";
import { DEFAULT_CAPTURE_WINDOW } from "../config.js";
import { isValidCapturesArgs } from "./memory-grammar.js";
import type { MemoryCommandOptions } from "./memory-options.js";

/** Read-only capture view and confirmed clear of this project's capture records. */
export async function runCapturesCommand(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  args: readonly string[],
): Promise<void> {
  const usage = "Usage: /dual-mem captures | /dual-mem captures clear [archive]";
  if (!isValidCapturesArgs(args)) {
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
