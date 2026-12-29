/**
 * `/dual-mem` command registration and thin dispatcher.
 *
 * The dispatcher only tokenizes arguments, validates arity and routes to the
 * owning handler module; command names, help text and completion stay identical.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parseDreamRunMode } from "../dream-mode.js";
import { completeMemoryArgs } from "./memory-autocomplete.js";
import { runCapturesCommand } from "./memory-captures.js";
import {
  createDomain,
  fillConfigDefaultsCommand,
  openConfigPanel,
  selectSessionDomains,
  updateDomain,
} from "./memory-config.js";
import { showConflictsCommand } from "./memory-conflicts.js";
import { showEntries, showLog, showMemoryPanel, undo } from "./memory-crud.js";
import { runDoctorCommand, runSearchCommand } from "./memory-diagnostics.js";
import {
  handleDreamNightly,
  handleDreamReset,
  handleDreamRetry,
  handleDreamSay,
  handleDreamSessionEnd,
  showDreamStats,
  showDreamView,
} from "./memory-dream.js";
import { showFeedback } from "./memory-feedback.js";
import {
  COMMAND_USAGE,
  parseCommandArgs,
  parseDomainNewArgs,
  parseDomainUpdateArgs,
} from "./memory-grammar.js";
import type { MemoryCommandOptions } from "./memory-options.js";
import { showPendingPanel } from "./memory-pending.js";
import { handleQuarantine } from "./memory-quarantine.js";
import { audit, refreshSnapshot, resetUsageCounters, showStatus } from "./memory-status.js";
import { handleTrash } from "./memory-trash.js";

export type { MemoryCommandOptions } from "./memory-options.js";

export function registerMemoryCommand(pi: ExtensionAPI, options: MemoryCommandOptions): void {
  pi.registerCommand("dual-mem", {
    description:
      "Show domain memory status, search entries, refresh, log, undo, or review pending writes",
    getArgumentCompletions: (prefix: string) => completeMemoryArgs(prefix, options),
    handler: async (args, ctx) => {
      const { action, parts } = parseCommandArgs(args);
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
      if (action === "conflicts" && parts.length <= 1) {
        await showConflictsCommand(ctx, options);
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
        await resetUsageCounters(ctx, options);
        return;
      }
      if (action === "refresh" && parts.length <= 1) {
        await refreshSnapshot(ctx, options);
        return;
      }
      if (action === "domains" && parts.length <= 1) {
        await selectSessionDomains(pi, ctx, options);
        return;
      }
      if (action === "show" && parts.length <= 2) {
        await showEntries(ctx, options, parts[1] ?? "all");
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
      if (action === "domain") {
        const domainNew = parseDomainNewArgs(parts);
        if (domainNew !== undefined) {
          await createDomain(ctx, options, domainNew.name, domainNew.description);
          return;
        }
        const domainUpdate = parseDomainUpdateArgs(parts);
        if (domainUpdate !== undefined) {
          await updateDomain(ctx, options, domainUpdate.name, domainUpdate.description);
          return;
        }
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
        await handleDreamSay(ctx, options, parts.slice(1));
        return;
      }
      if (action === "dream-nightly") {
        await handleDreamNightly(ctx, options, parts.slice(1));
        return;
      }
      if (action === "dream-session-end") {
        await handleDreamSessionEnd(ctx, options, parts.slice(1));
        return;
      }
      if (action === "dream-retry" && parts.length <= 1) {
        await handleDreamRetry(ctx, options);
        return;
      }
      if (action === "dream-reset") {
        if (parts.length > 1) {
          ctx.ui.notify("Usage: /dual-mem dream-reset (no arguments)", "info");
          return;
        }
        await handleDreamReset(ctx, options);
        return;
      }
      if (action === "dream-view") {
        const modeArg = parts[1];
        const mode = modeArg === undefined ? undefined : parseDreamRunMode(modeArg);
        if (parts.length > 2 || (modeArg !== undefined && mode === undefined)) {
          ctx.ui.notify("Usage: /dual-mem dream-view [full|light]", "info");
          return;
        }
        await showDreamView(ctx, options, mode);
        return;
      }
      if (action === "dream-stats" && parts.length <= 1) {
        await showDreamStats(ctx, options);
        return;
      }
      if (action === "quarantine") {
        await handleQuarantine(ctx, options, parts.slice(1));
        return;
      }
      if (action === "trash") {
        await handleTrash(ctx, options, parts.slice(1));
        return;
      }
      ctx.ui.notify(COMMAND_USAGE, "info");
    },
  });
}
