/**
 * Read-only doctor and search handlers for `/dual-mem`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { resolveCaptureProject } from "../capture-observation.js";
import { formatDoctorReport, runDoctor } from "../doctor.js";
import { formatMemorySearchReport, searchMemories } from "../memory-search.js";
import { readSessionDomains, resolveActiveDomains } from "../session-domains.js";
import type { MemoryCommandOptions } from "./memory-options.js";

/** Read-only doctor health check: OK/WARN/FAIL findings with paths and next steps. */
export async function runDoctorCommand(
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
export async function runSearchCommand(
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
