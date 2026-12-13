/**
 * pi-dual-mem: a global memory store shared across projects and a project
 * memory store isolated to the current repository. This entry registers the
 * prompt sections, the snapshot lifecycle, the memory tools and `/dual-mem`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { ChangeLog } from "./changes.js";
import { registerMemoryCommand } from "./commands/memory.js";
import { type DualMemConfig, loadConfig } from "./config.js";
import {
  memorySections,
  renderMemorySection,
  renderSectionsForPrompt,
  sectionsMissingFrom,
} from "./injection.js";
import { findLegacyMemoryTools, legacyMemoryWarning } from "./legacy-memory.js";
import { PendingWrites } from "./pending.js";
import { ProjectStoreResolver } from "./project-store.js";
import { SnapshotService } from "./snapshot.js";
import { MemoryStore } from "./store.js";
import { createDeleteTool } from "./tools/delete.js";
import { createMoveTool } from "./tools/move.js";
import { createReadTool } from "./tools/read.js";
import { createUpsertTool } from "./tools/upsert.js";

const STATUS_KEY = "pi-dual-mem";

export default function piDualMemExtension(pi: ExtensionAPI): void {
  // Loading runs with throwing action stubs: settings may only be read from a
  // real runtime (session_start or a later action), never in this factory.
  let config: DualMemConfig = loadConfig({});
  let configLoaded = false;

  const globalStore = new MemoryStore({
    filePath: join(config.dataDir, "global", "MEMORY.md"),
    charLimit: config.globalCharLimit,
  });
  const changeLog = new ChangeLog(config.dataDir);
  const pendingWrites = new PendingWrites();
  const projectResolver = new ProjectStoreResolver(config.dataDir, config.projectCharLimit, {
    projectKey: config.projectKey,
    aliases: config.projectAliases,
  });

  const applyConfig = (next: DualMemConfig): void => {
    config = next;
    configLoaded = true;
    globalStore.configure(join(next.dataDir, "global", "MEMORY.md"), next.globalCharLimit);
    changeLog.configure(next.dataDir);
    projectResolver.configure(next.dataDir, next.projectCharLimit, {
      projectKey: next.projectKey,
      aliases: next.projectAliases,
    });
  };
  const ensureConfig = (): DualMemConfig => {
    if (!configLoaded) applyConfig(loadConfig(pi.getSettings()));
    return config;
  };
  const refreshConfig = (): DualMemConfig => {
    applyConfig(loadConfig(pi.getSettings()));
    return config;
  };

  const resolveProjectStore = async (ctx: ExtensionToolContext) => {
    ensureConfig();
    return (await projectResolver.resolve(ctx.cwd)).store;
  };
  const snapshots = new SnapshotService(pi, async (ctx: ExtensionContext) => {
    ensureConfig();
    const global = await readSection(globalStore);
    const project = await readProjectSection(projectResolver, ctx);
    return { global, project };
  });

  const refreshStatus = async (ctx: ExtensionContext): Promise<void> => {
    ensureConfig();
    const status = await buildStatus(globalStore, projectResolver, ctx);
    ctx.ui.setStatus(STATUS_KEY, status);
  };

  pi.on("session_start", async (_event, ctx) => {
    const activeConfig = refreshConfig();
    for (const warning of activeConfig.warnings) {
      ctx.ui.notify(`[pi-dual-mem] ${warning}`, "warning");
    }
    const legacyTools = findLegacyMemoryTools(pi.getActiveTools());
    if (legacyTools.length > 0) {
      ctx.ui.notify(`[pi-dual-mem] ${legacyMemoryWarning(legacyTools)}`, "warning");
    }
    snapshots.reset();
    projectResolver.clear();
    await refreshStatus(ctx).catch(() => {});
  });
  pi.on("before_agent_start", async (event, ctx) => {
    ensureConfig();
    const snapshot = await snapshots.ensure(ctx);
    const sections = memorySections(snapshot);
    event.systemPromptOptions.sections = {
      ...event.systemPromptOptions.sections,
      ...sections,
    };
    await refreshStatus(ctx).catch(() => {});
    // A handler that ran before this extension may have returned { systemPrompt };
    // pi then freezes that text in forceSystemPrompt and later section changes are
    // not rendered. Append our sections to the frozen text and freeze it again.
    const frozen = event.systemPromptOptions.forceSystemPrompt;
    if (typeof frozen !== "string") return;
    // Append only what the frozen text lacks, so a second copy of this extension or an
    // earlier handler that already rendered these sections does not duplicate them.
    const rendered = renderSectionsForPrompt(sectionsMissingFrom(frozen, sections));
    if (rendered === "") return;
    return {
      systemPrompt: frozen === "" ? rendered : `${frozen}\n\n${rendered}`,
    };
  });

  pi.on("session_compact", async (_event, ctx) => {
    ensureConfig();
    await snapshots.refresh(ctx);
    await refreshStatus(ctx).catch(() => {});
  });

  pi.on("session_tree", async (_event, ctx) => {
    ensureConfig();
    // Navigating the tree can switch branches; the next turn must select the
    // snapshot stored on the new branch instead of reusing the cache.
    snapshots.reset();
    await refreshStatus(ctx).catch(() => {});
  });

  const writeOptions = {
    writePolicy: () => config.writePolicy,
    pendingWrites,
    changeLog,
    ensureConfig,
  };
  pi.registerTool(
    createUpsertTool({
      globalStore,
      resolveProjectStore,
      onChanged: refreshStatus,
      ...writeOptions,
    }),
  );
  pi.registerTool(
    createDeleteTool({
      globalStore,
      resolveProjectStore,
      onChanged: refreshStatus,
      ...writeOptions,
    }),
  );
  pi.registerTool(
    createMoveTool({
      globalStore,
      resolveProjectStore,
      onChanged: refreshStatus,
      ...writeOptions,
    }),
  );
  pi.registerTool(createReadTool({ globalStore, resolveProjectStore, ensureConfig }));
  registerMemoryCommand(pi, {
    globalStore,
    projectResolver,
    snapshots,
    changeLog,
    pendingWrites,
    onChanged: refreshStatus,
    ensureConfig,
  });
}

async function readProjectSection(
  resolver: ProjectStoreResolver,
  ctx: ExtensionContext,
): Promise<string> {
  try {
    const resolved = await resolver.resolve(ctx.cwd);
    return await readSection(resolved.store);
  } catch {
    return "";
  }
}

async function readSection(store: MemoryStore): Promise<string> {
  try {
    const state = await store.read();
    return renderMemorySection(state.entries);
  } catch {
    // Injection treats an unreadable store as empty; /dual-mem status reports
    // the failure separately instead of breaking every turn.
    return "";
  }
}

async function buildStatus(
  globalStore: MemoryStore,
  resolver: ProjectStoreResolver,
  ctx: ExtensionContext,
): Promise<string> {
  const [global, project] = await Promise.all([
    storePercentage(globalStore),
    resolver
      .resolve(ctx.cwd)
      .then((resolved) => storePercentage(resolved.store))
      .catch(() => "unavailable"),
  ]);
  if (global === "unavailable" && project === "unavailable") return "memory unavailable";
  return `mem G ${global} · P ${project}`;
}

async function storePercentage(store: MemoryStore): Promise<string> {
  try {
    const state = await store.read();
    if (state.charLimit === 0) return "0%";
    return `${Math.round((state.usage / state.charLimit) * 1000) / 10}%`;
  } catch {
    return "unavailable";
  }
}
