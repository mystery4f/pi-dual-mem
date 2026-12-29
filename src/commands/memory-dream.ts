/**
 * Dream run, steer, retry, reset and transcript view handlers for `/dual-mem`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { resolveCaptureProject } from "../capture-observation.js";
import type { DreamRunMode } from "../dream-mode.js";
import {
  DREAM_STATS_DAYS,
  dreamRunRecordsDir,
  dreamStatsSince,
  formatDreamStats,
  readDreamRunRecords,
  summarizeDreamRunRecords,
} from "../dream-run-records.js";
import { activeDreamSession } from "../dream-state.js";
import {
  type DreamViewProjectData,
  type DreamViewProjectLoad,
  listDreamViewProjects,
  loadDreamViewProject,
} from "../dream-view.js";
import { projectPath } from "../project-key.js";
import { DreamViewPanel } from "../ui/dream-view-panel.js";
import { type DetailRefresher, startDetailRefresher } from "../ui/dream-view-refresh.js";
import { dreamRoundRequestError, joinRequestText } from "./memory-grammar.js";
import { DEFAULT_DREAM_VIEW_REFRESH_MS, type MemoryCommandOptions } from "./memory-options.js";

/**
 * The dream state file for one durable transcript directory. The directory's
 * final segment is its encoded project key; using `basename` keeps this right
 * on Windows, where splitting on "/" would leave the whole path as the segment.
 */
export function dreamStatePath(dataDir: string, directory: string): string {
  return projectPath(dataDir, ["dreams", "state"], basename(directory));
}

export async function handleDreamSay(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  requestParts: readonly string[],
): Promise<void> {
  const request = joinRequestText(requestParts);
  if (request === "") {
    ctx.ui.notify("Usage: /dual-mem dream-say <text...>", "info");
    return;
  }
  const requestError = dreamRoundRequestError(request);
  if (requestError !== undefined) {
    ctx.ui.notify(requestError, "warning");
    return;
  }
  const steerOutcome =
    options.dreamSay === undefined ? undefined : await options.dreamSay(ctx, request);
  if (steerOutcome === "steered") {
    ctx.ui.notify("[pi-dual-mem] Message appended to the running dream round.", "info");
    return;
  }
  if (steerOutcome === undefined && options.projectStateStore !== undefined) {
    const projectKey = await resolveProjectKeyForOptions(ctx, options);
    const state =
      projectKey === undefined
        ? undefined
        : await options.projectStateStore.load(projectKey).catch(() => undefined);
    const otherSession = activeDreamSession(state, {
      excludeSessionId: ctx.sessionManager.getSessionId(),
      ...(options.now === undefined ? {} : { now: options.now() }),
      ...(options.dreamStateTtlMs === undefined ? {} : { ttlMs: options.dreamStateTtlMs }),
    });
    if (otherSession !== undefined) {
      ctx.ui.notify(
        `[pi-dual-mem] Dream is running in session ${otherSession}. Run /dual-mem dream-say there, or /dual-mem dream-nightly to queue a round.`,
        "info",
      );
      return;
    }
  }
  if (options.dream === undefined) {
    ctx.ui.notify("Dream is not configured.", "warning");
    return;
  }
  await options.dream(ctx, { request });
}

export async function handleDreamNightly(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  requestParts: readonly string[],
): Promise<void> {
  if (options.dream === undefined) {
    ctx.ui.notify("Dream is not configured.", "warning");
    return;
  }
  const request = joinRequestText(requestParts);
  const requestError = dreamRoundRequestError(request);
  if (requestError !== undefined) {
    ctx.ui.notify(requestError, "warning");
    return;
  }
  await options.dream(ctx, { ...(request === "" ? {} : { request }), mode: "full" });
}

export async function handleDreamSessionEnd(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  requestParts: readonly string[],
): Promise<void> {
  if (options.dream === undefined) {
    ctx.ui.notify("Dream is not configured.", "warning");
    return;
  }
  const request = joinRequestText(requestParts);
  const requestError = dreamRoundRequestError(request);
  if (requestError !== undefined) {
    ctx.ui.notify(requestError, "warning");
    return;
  }
  await options.dream(ctx, {
    ...(request === "" ? {} : { request }),
    mode: "light",
  });
}

export async function handleDreamRetry(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  if (options.dreamRetry === undefined) {
    ctx.ui.notify("Dream is not configured.", "warning");
    return;
  }
  await options.dreamRetry(ctx);
}

export async function handleDreamReset(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  if (options.dreamReset === undefined) {
    ctx.ui.notify("Dream is not configured.", "warning");
    return;
  }
  await options.dreamReset(ctx);
}

async function resolveProjectKeyForOptions(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<string | undefined> {
  const currentConfig = options.ensureConfig?.();
  const resolved = await resolveCaptureProject(ctx.cwd, {
    projectKey: currentConfig?.projectKey,
    aliases: currentConfig?.projectAliases,
  }).catch(() => undefined);
  return resolved?.projectKey;
}

/** Read-only 7-day dream run summary: calls, failures, skips, candidates and models. */
export async function showDreamStats(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const config = options.loadDoctorConfig?.(ctx.cwd) ?? options.ensureConfig?.();
  if (config === undefined) {
    ctx.ui.notify("Dream stats are unavailable; no data directory is configured.", "warning");
    return;
  }
  const now = options.now?.() ?? new Date();
  const records = await readDreamRunRecords(config.dataDir).catch(() => undefined);
  if (records === undefined) {
    ctx.ui.notify("Could not read dream run records.", "warning");
    return;
  }
  const stats = summarizeDreamRunRecords(records, { since: dreamStatsSince(now) });
  ctx.ui.notify(
    formatDreamStats(stats, {
      days: DREAM_STATS_DAYS,
      recordsDir: dreamRunRecordsDir(config.dataDir),
    }),
    "info",
  );
}

export async function showDreamView(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  mode?: DreamRunMode,
): Promise<void> {
  const config = options.ensureConfig?.();
  if (config === undefined) {
    ctx.ui.notify("Dream transcripts are unavailable; no data directory is configured.", "warning");
    return;
  }
  const captureProject = await resolveCaptureProject(ctx.cwd, {
    projectKey: config.projectKey,
    aliases: config.projectAliases,
  });
  const listed = await listDreamViewProjects(config.dataDir, {
    currentProjectKey: captureProject.projectKey,
  });
  const refreshMs = Math.max(0, options.dreamViewRefreshMs ?? DEFAULT_DREAM_VIEW_REFRESH_MS);
  await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
    const render = (): void => {
      (tui as unknown as { requestRender?: () => void } | undefined)?.requestRender?.();
    };
    let refresher: DetailRefresher | undefined;
    const lastUsable = new Map<string, DreamViewProjectData>();
    const lastSignatures = new Map<string, string>();
    const projectSignature = async (directory: string): Promise<string> => {
      const parts: string[] = [];
      const appendStats = async (path: string, label: string): Promise<void> => {
        try {
          const info = await stat(path);
          parts.push(`${label}:${info.mtimeMs}:${info.size}`);
        } catch {
          // Missing files are part of the signature; the load below reports the real state.
        }
      };
      await appendStats(dreamStatePath(config.dataDir, directory), "state");
      try {
        const entries = await readdir(directory, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          await appendStats(join(directory, entry.name), entry.name);
        }
      } catch {
        // Directory may not exist yet; keep the signature empty so the load runs.
      }
      return parts.sort().join("|");
    };
    const loadProjectData = async (
      directory: string,
      onPartial?: (data: DreamViewProjectData) => void,
    ): Promise<DreamViewProjectLoad> => {
      if (onPartial === undefined) {
        const signature = await projectSignature(directory);
        if (lastSignatures.get(directory) === signature && lastUsable.has(directory)) {
          return { ok: true, data: lastUsable.get(directory) as DreamViewProjectData };
        }
        lastSignatures.set(directory, signature);
      }
      const result = await loadDreamViewProject(directory, {
        dataDir: config.dataDir,
        ...(options.now === undefined ? {} : { now: options.now() }),
        ...(options.dreamStateTtlMs === undefined ? {} : { stateTtlMs: options.dreamStateTtlMs }),
        ...(mode === undefined ? {} : { mode }),
        ...(onPartial === undefined ? {} : { onPartial }),
      });
      if (result.ok) {
        lastUsable.set(directory, result.data);
        return result;
      }
      if (result.partial !== undefined) {
        lastUsable.set(directory, result.partial);
        return result;
      }
      const previous = lastUsable.get(directory);
      return previous === undefined ? result : { ...result, partial: previous };
    };
    const panel = new DreamViewPanel({
      theme,
      keybindings,
      projects: listed.projects,
      root: listed.root,
      ...(listed.error === undefined ? {} : { error: listed.error }),
      loadProject: (project) =>
        loadProjectData(project.directory, (data) =>
          panel.updateDetail(project, { ok: true, data }),
        ),
      requestRender: render,
      done: () => {
        refresher?.stop();
        done(undefined);
      },
      ...(options.isDreamRunning === undefined ? {} : { isDreamRunning: options.isDreamRunning }),
    });
    // A read-only poll keeps the open panel live while a dream runs; it stops
    // with the panel and only runs in detail view.
    refresher = startDetailRefresher({
      intervalMs: refreshMs,
      isActive: () => !panel.isFinished && panel.currentMode === "detail",
      load: async () => {
        const project = listed.projects[panel.cursor];
        if (project === undefined) return;
        panel.updateDetail(project, await loadProjectData(project.directory));
      },
      unref: true,
    });
    return panel;
  });
}
