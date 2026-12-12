/**
 * pi-dual-mem: a global memory store shared across projects and a project
 * memory store isolated to the current repository. This entry registers the
 * prompt sections, the snapshot lifecycle and the memory tools.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "./config.js";
import { MEMORY_GUIDANCE, renderMemorySection } from "./injection.js";
import { ProjectStoreResolver } from "./project-store.js";
import { SnapshotService } from "./snapshot.js";
import { MemoryStore } from "./store.js";
import { createUpsertTool } from "./tools/upsert.js";

export default function piDualMemExtension(pi: ExtensionAPI): void {
  const config = loadConfig(pi.getSettings());
  for (const warning of config.warnings) console.warn(`[pi-dual-mem] ${warning}`);

  const globalStore = new MemoryStore({
    filePath: join(config.dataDir, "global", "MEMORY.md"),
    charLimit: config.globalCharLimit,
  });
  const projectResolver = new ProjectStoreResolver(config.dataDir, config.projectCharLimit);

  const snapshots = new SnapshotService(pi, async (ctx: ExtensionContext) => {
    const global = await readSection(globalStore, "global_memory");
    const project = await readProjectSection(projectResolver, ctx);
    return { global, project };
  });

  pi.on("session_start", () => {
    snapshots.reset();
    projectResolver.clear();
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const snapshot = await snapshots.ensure(ctx);
    event.systemPromptOptions.sections = {
      ...event.systemPromptOptions.sections,
      global_memory: snapshot.global,
      project_memory: snapshot.project,
      memory_guidance: MEMORY_GUIDANCE,
    };
  });

  pi.registerTool(
    createUpsertTool({
      globalStore,
      resolveProjectStore: async (ctx) => (await projectResolver.resolve(ctx.cwd)).store,
    }),
  );
}

async function readProjectSection(
  resolver: ProjectStoreResolver,
  ctx: ExtensionContext,
): Promise<string> {
  try {
    const resolved = await resolver.resolve(ctx.cwd);
    return await readSection(resolved.store, "project_memory");
  } catch {
    return "";
  }
}

async function readSection(
  store: MemoryStore,
  section: "global_memory" | "project_memory",
): Promise<string> {
  try {
    const state = await store.read();
    return renderMemorySection(state.entries, section);
  } catch {
    // Injection treats an unreadable store as empty; the status command reports
    // the failure separately instead of breaking every turn.
    return "";
  }
}
