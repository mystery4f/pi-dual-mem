/**
 * pi-dual-mem: a global memory store shared across projects and a project
 * memory store isolated to the current repository. This entry registers the
 * prompt sections, the snapshot lifecycle, the memory tools and `/dual-mem`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { basename, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { ChangeLog } from "./changes.js";
import { registerMemoryCommand } from "./commands/memory.js";
import { type DualMemConfig, legacySettingsWarning, loadConfig, userConfigPath } from "./config.js";
import { DomainLayout } from "./domain-store.js";
import { DomainStores } from "./domain-stores.js";
import { backupRootFor } from "./entry-store.js";
import {
  type DomainBlock,
  memorySections,
  renderDomainsSection,
  renderEntryIndexLines,
  renderSectionsForPrompt,
  sectionsMissingFrom,
} from "./injection.js";
import { findLegacyMemoryTools, legacyMemoryWarning } from "./legacy-memory.js";
import { PendingWrites } from "./pending.js";
import { SnapshotService } from "./snapshot.js";
import { createCreateDomainTool } from "./tools/create-domain.js";
import { createDeleteTool } from "./tools/delete.js";
import { createListDomainsTool } from "./tools/list-domains.js";
import { createMoveTool } from "./tools/move.js";
import { createReadTool } from "./tools/read.js";
import { createUpsertTool } from "./tools/upsert.js";

const STATUS_KEY = "pi-dual-mem";

export interface ExtensionOptions {
  /** pi agent directory holding `pi-dual-mem.json`; defaults to pi's own agent dir. */
  readonly agentDir?: string;
  /** Project root read for `.pi/pi-dual-mem.json`; defaults to the process cwd. */
  readonly cwd?: string;
}

export default function piDualMemExtension(pi: ExtensionAPI, options: ExtensionOptions = {}): void {
  // Loading runs with throwing action stubs: settings may only be read from a
  // real runtime (session_start or a later action), never in this factory.
  let config: DualMemConfig = loadConfig();
  let configLoaded = false;
  const agentDir = options.agentDir ?? getAgentDir();
  const configCwd = options.cwd ?? process.cwd();

  const changeLog = new ChangeLog(config.dataDir);
  const pendingWrites = new PendingWrites();
  const domainLayout = new DomainLayout({
    dataDir: config.dataDir,
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
    keyOptions: { projectKey: config.projectKey, aliases: config.projectAliases },
    activeDomains: config.activeDomains,
    definedDomains: config.domainDefinitions,
  });
  const domainStores = new DomainStores({
    layout: domainLayout,
    globalEntriesDir: join(config.dataDir, "global", "entries"),
    globalBackupDir: join(backupRootFor(config.dataDir), "global", "entries"),
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
  });

  const applyConfig = (next: DualMemConfig): void => {
    config = next;
    configLoaded = true;
    changeLog.configure(next.dataDir);
    domainLayout.configure({
      dataDir: next.dataDir,
      bodyLimit: next.entryBodyCharLimit,
      descriptionLimit: next.descriptionCharLimit,
      keyOptions: { projectKey: next.projectKey, aliases: next.projectAliases },
      activeDomains: next.activeDomains,
      definedDomains: next.domainDefinitions,
    });
    domainStores.configure({
      layout: domainLayout,
      globalEntriesDir: join(next.dataDir, "global", "entries"),
      globalBackupDir: join(backupRootFor(next.dataDir), "global", "entries"),
      bodyLimit: next.entryBodyCharLimit,
      descriptionLimit: next.descriptionCharLimit,
    });
  };
  const ensureConfig = (): DualMemConfig => {
    if (!configLoaded) applyConfig(loadConfig({ agentDir, cwd: configCwd }));
    return config;
  };
  const refreshConfig = (cwd: string): DualMemConfig => {
    applyConfig(loadConfig({ agentDir, cwd }));
    return config;
  };

  const snapshots = new SnapshotService(pi, async (ctx: ExtensionContext) => {
    ensureConfig();
    const global = await readGlobalSection(domainStores, ctx);
    const domains = await readDomainsSection(domainLayout, ctx);
    return { global, domains };
  });

  const refreshStatus = async (ctx: ExtensionContext): Promise<void> => {
    const activeConfig = ensureConfig();
    const status = await buildStatus(domainStores, ctx, activeConfig.indexCharLimit);
    ctx.ui.setStatus(STATUS_KEY, status);
  };

  pi.on("session_start", async (_event, ctx) => {
    const activeConfig = refreshConfig(ctx.cwd);
    for (const warning of activeConfig.warnings) {
      ctx.ui.notify(`[pi-dual-mem] ${warning}`, "warning");
    }
    const legacySettings = legacySettingsWarning(pi.getSettings());
    if (legacySettings !== undefined) {
      ctx.ui.notify(`[pi-dual-mem] ${legacySettings}`, "warning");
    }
    const legacyTools = findLegacyMemoryTools(pi.getActiveTools());
    if (legacyTools.length > 0) {
      ctx.ui.notify(`[pi-dual-mem] ${legacyMemoryWarning(legacyTools)}`, "warning");
    }
    snapshots.reset();
    domainLayout.clear();
    domainStores.clear();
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
      domainStores,
      onChanged: refreshStatus,
      ...writeOptions,
    }),
  );
  pi.registerTool(
    createDeleteTool({
      domainStores,
      onChanged: refreshStatus,
      ...writeOptions,
    }),
  );
  pi.registerTool(
    createMoveTool({
      domainStores,
      onChanged: refreshStatus,
      ...writeOptions,
    }),
  );
  pi.registerTool(createReadTool({ domainStores, ensureConfig }));
  pi.registerTool(
    createCreateDomainTool({
      ensureConfig,
      onChanged: refreshStatus,
      userConfigPath: userConfigPath(agentDir),
    }),
  );
  pi.registerTool(createListDomainsTool({ layout: domainLayout, ensureConfig }));
  registerMemoryCommand(pi, {
    domainStores,
    snapshots,
    changeLog,
    pendingWrites,
    onChanged: refreshStatus,
    ensureConfig,
    userConfigPath: userConfigPath(agentDir),
  });
}

/**
 * Build the `dual-mem-domains` text: the self domain first, then each active
 * shared domain, as index blocks with an Active domains index up front.
 */
async function readDomainsSection(layout: DomainLayout, ctx: ExtensionContext): Promise<string> {
  try {
    const resolved = await layout.resolve(ctx.cwd);
    const selfEntries = await resolved.self.read();
    const selfBlock: DomainBlock = {
      heading: `## this project (${basename(resolved.identity.root)})`,
      lines: renderEntryIndexLines(selfEntries.entries),
    };
    const sharedBlocks: DomainBlock[] = [];
    const sharedDescriptions: { name: string; description: string }[] = [];
    for (const shared of resolved.shared) {
      const state = await shared.store.read();
      sharedBlocks.push({
        heading: `## domain ${shared.name} — ${layout.definedDomain(shared.name)?.description ?? ""}`,
        lines: renderEntryIndexLines(state.entries),
      });
      const definition = layout.definedDomain(shared.name);
      sharedDescriptions.push({ name: shared.name, description: definition?.description ?? "" });
    }
    return renderDomainsSection({
      self: selfBlock,
      shared: sharedBlocks,
      selfDescription: "the current repository's own memory",
      sharedDescriptions,
    });
  } catch {
    // Injection treats an unreadable layout as empty; /dual-mem status reports
    // the failure separately instead of breaking every turn.
    return "";
  }
}

async function readGlobalSection(
  domainStores: DomainStores,
  ctx: ExtensionContext,
): Promise<string> {
  try {
    const resolved = await domainStores.resolve(ctx, "global");
    if (!resolved.ok) return "";
    const state = await resolved.value.store.read();
    return renderEntryIndexLines(state.entries).join("\n");
  } catch {
    // Injection treats an unreadable store as empty; /dual-mem status reports
    // the failure separately instead of breaking every turn.
    return "";
  }
}

async function buildStatus(
  domainStores: DomainStores,
  ctx: ExtensionContext,
  indexLimit: number,
): Promise<string> {
  try {
    const libraries = await domainStores.resolveAll(ctx);
    const states = await Promise.all(libraries.map(async (library) => library.store.read()));
    const usage = states.map((state) => state.indexUsage);
    const global = percentOf(usage[0] ?? 0, indexLimit);
    const self = percentOf(usage[1] ?? 0, indexLimit);
    const domains = usage.slice(2);
    const parts = [`mem G ${global}%`, `S ${self}%`];
    if (domains.length > 0) {
      const usageSum = domains.reduce((sum, value) => sum + value, 0);
      parts.push(`D ${percentOf(usageSum, indexLimit * domains.length)}%`);
    }
    return parts.join(" · ");
  } catch {
    return "memory unavailable";
  }
}

function percentOf(usage: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.min(100, Math.round((usage / limit) * 100));
}
