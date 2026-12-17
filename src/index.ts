/**
 * pi-dual-mem: a global memory store shared across projects and a project
 * memory store isolated to the current repository. This entry registers the
 * prompt sections, the snapshot lifecycle, the memory tools and `/dual-mem`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { indexCapacity } from "./capacity.js";
import { ChangeLog } from "./changes.js";
import { registerMemoryCommand } from "./commands/memory.js";
import {
  type DreamModelConfig,
  type DualMemConfig,
  legacySettingsWarning,
  loadConfig,
  userConfigPath,
} from "./config.js";
import { runHeuristicCuration } from "./curate.js";
import { DomainLayout } from "./domain-store.js";
import { DomainStores } from "./domain-stores.js";
import { createPiDreamProvider, type DreamProvider, runDream } from "./dream.js";
import type { EntryRecord } from "./entry-file.js";
import { backupRootFor } from "./entry-store.js";
import { memorySections, renderSectionsForPrompt, sectionsMissingFrom } from "./injection.js";
import { applyInjectionBudgetWithKept, collectSections } from "./injection-budget.js";
import { findLegacyMemoryTools, legacyMemoryWarning } from "./legacy-memory.js";
import { formatPendingSummary, type PendingWrite, PendingWrites } from "./pending.js";
import { ProvenanceStore } from "./provenance.js";
import { QuarantineStore } from "./quarantine.js";
import { readSessionDomains, resolveActiveDomains } from "./session-domains.js";
import { SnapshotService } from "./snapshot.js";
import { createCreateDomainTool } from "./tools/create-domain.js";
import { createDeleteTool } from "./tools/delete.js";
import { createListDomainsTool } from "./tools/list-domains.js";
import { createListMemoriesTool } from "./tools/list-memories.js";
import { createMoveTool } from "./tools/move.js";
import { createReadTool } from "./tools/read.js";
import { createUpsertTool } from "./tools/upsert.js";
import { StatusWidget } from "./ui/status-widget.js";
import { type UsageEntryTarget, UsageStore } from "./usage.js";

const STATUS_WIDGET_KEY = "pi-dual-mem-status";

export interface ExtensionOptions {
  /** pi agent directory holding `pi-dual-mem.json`; defaults to pi's own agent dir. */
  readonly agentDir?: string;
  /** Project root read for `.pi/pi-dual-mem.json`; defaults to the process cwd. */
  readonly cwd?: string;
  /** Override the dream model provider factory for tests. */
  readonly createDreamProvider?: (ctx: ExtensionContext, config: DreamModelConfig) => DreamProvider;
}

export default function piDualMemExtension(pi: ExtensionAPI, options: ExtensionOptions = {}): void {
  // Loading runs with throwing action stubs: settings may only be read from a
  // real runtime (session_start or a later action), never in this factory.
  let config: DualMemConfig = loadConfig();
  let configLoaded = false;
  const agentDir = options.agentDir ?? getAgentDir();
  let configCwd = options.cwd ?? process.cwd();
  let sessionDomains: readonly string[] | undefined;
  const changeLog = new ChangeLog(config.dataDir);
  const usage = new UsageStore(config.dataDir);
  const provenance = new ProvenanceStore(config.dataDir);
  const quarantine = new QuarantineStore(config.dataDir);
  const pendingWrites = new PendingWrites();
  let dreamRunning = false;
  const domainLayout = new DomainLayout({
    dataDir: config.dataDir,
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
    indexLimit: config.indexCharLimit,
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
    indexLimit: config.indexCharLimit,
  });

  let configSignature = "";
  const applyConfig = (next: DualMemConfig): void => {
    config = next;
    configLoaded = true;
    configSignature = JSON.stringify(next);
    changeLog.configure(next.dataDir);
    usage.configure(next.dataDir);
    provenance.configure(next.dataDir);
    quarantine.configure(next.dataDir);
    domainLayout.configure({
      dataDir: next.dataDir,
      bodyLimit: next.entryBodyCharLimit,
      descriptionLimit: next.descriptionCharLimit,
      indexLimit: next.indexCharLimit,
      keyOptions: { projectKey: next.projectKey, aliases: next.projectAliases },
      activeDomains: resolveActiveDomains(next, sessionDomains),
      definedDomains: next.domainDefinitions,
    });
    domainStores.configure({
      layout: domainLayout,
      globalEntriesDir: join(next.dataDir, "global", "entries"),
      globalBackupDir: join(backupRootFor(next.dataDir), "global", "entries"),
      bodyLimit: next.entryBodyCharLimit,
      descriptionLimit: next.descriptionCharLimit,
      indexLimit: next.indexCharLimit,
    });
  };
  const ensureConfig = (): DualMemConfig => {
    const next = loadConfig({ agentDir, cwd: configCwd });
    if (!configLoaded || JSON.stringify(next) !== configSignature) applyConfig(next);
    return config;
  };
  const refreshConfig = (cwd: string): DualMemConfig => {
    configCwd = cwd;
    applyConfig(loadConfig({ agentDir, cwd }));
    return config;
  };

  const snapshots = new SnapshotService(
    pi,
    async (ctx: ExtensionContext) => {
      const activeConfig = ensureConfig();
      const sections = await collectSections(domainLayout, domainStores, ctx, provenance);
      const budgeted = applyInjectionBudgetWithKept(
        sections,
        activeConfig.injectionCharLimit,
        activeConfig.descriptionCharLimit,
      );
      const injected: UsageEntryTarget[] = [];
      const add = (entries: readonly EntryRecord[] | undefined, dir: string | undefined): void => {
        if (dir === undefined || entries === undefined) return;
        for (const entry of entries) injected.push({ dir, name: entry.name });
      };
      add(budgeted.kept[0], sections.globalPath);
      add(budgeted.kept[1], sections.selfPath);
      for (const [offset, domain] of sections.shared.entries())
        add(budgeted.kept[offset + 2], domain.path);
      return { content: budgeted.content, injected };
    },
    async (injected) => {
      await usage.recordInjections(injected);
    },
  );

  const statusExpanded = new Map<string, boolean>();
  const refreshStatus = async (ctx: ExtensionContext): Promise<void> => {
    const activeConfig = ensureConfig();
    const status = await buildStatus(
      domainStores,
      ctx,
      activeConfig.indexCharLimit,
      pendingWrites.list(),
    );
    ctx.ui.setWidget(
      STATUS_WIDGET_KEY,
      (tui) =>
        new StatusWidget({
          collapsed: status.collapsed,
          expanded: status.expanded,
          isExpanded: () => statusExpanded.get(STATUS_WIDGET_KEY) === true,
          onToggle: () => {
            statusExpanded.set(STATUS_WIDGET_KEY, statusExpanded.get(STATUS_WIDGET_KEY) !== true);
            tui.requestRender();
          },
        }),
      {
        placement: "aboveEditor",
      },
    );
  };

  pi.on("session_start", async (_event, ctx) => {
    sessionDomains = readSessionDomains(
      ctx.sessionManager.getBranch(),
      ctx.sessionManager.getSessionId(),
    );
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
    let curationMessage: Awaited<ReturnType<typeof runHeuristicCuration>>["message"];
    if (event.messageType === "user") {
      try {
        const curation = await runHeuristicCuration({
          ctx,
          prompt: event.prompt,
          config,
          sessionDomains,
          domainStores,
          pendingWrites,
          changeLog,
          provenance,
          quarantine,
          onChanged: async (currentCtx) => {
            await refreshStatus(currentCtx);
          },
        });
        curationMessage = curation.message;
      } catch (error) {
        ctx.ui.notify(
          `[pi-dual-mem] Curation failed: ${error instanceof Error ? error.message : String(error)}`,
          "warning",
        );
      }
    }
    // A handler that ran before this extension may have returned { systemPrompt };
    // pi then freezes that text in forceSystemPrompt and later section changes are
    // not rendered. Append our sections to the frozen text and freeze it again.
    const frozen = event.systemPromptOptions.forceSystemPrompt;
    let systemPrompt: string | undefined;
    if (typeof frozen === "string") {
      // Append only what the frozen text lacks, so a second copy of this extension or an
      // earlier handler that already rendered these sections does not duplicate them.
      const rendered = renderSectionsForPrompt(sectionsMissingFrom(frozen, sections));
      if (rendered !== "") {
        systemPrompt = frozen === "" ? rendered : `${frozen}\n\n${rendered}`;
      }
    }
    if (systemPrompt !== undefined) {
      return curationMessage === undefined
        ? { systemPrompt }
        : { systemPrompt, message: curationMessage };
    }
    if (curationMessage !== undefined) return { message: curationMessage };
  });

  pi.on("session_compact", async (_event, ctx) => {
    ensureConfig();
    await snapshots.refresh(ctx);
    await refreshStatus(ctx).catch(() => {});
  });

  pi.on("session_tree", async (_event, ctx) => {
    ensureConfig();
    sessionDomains = readSessionDomains(
      ctx.sessionManager.getBranch(),
      ctx.sessionManager.getSessionId(),
    );
    applyConfig(config);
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
      provenance,
      onChanged: refreshStatus,
      ...writeOptions,
    }),
  );
  pi.registerTool(
    createDeleteTool({
      domainStores,
      usage,
      provenance,
      onChanged: refreshStatus,
      ...writeOptions,
    }),
  );
  pi.registerTool(
    createMoveTool({
      domainStores,
      usage,
      provenance,
      onChanged: refreshStatus,
      ...writeOptions,
    }),
  );
  pi.registerTool(createReadTool({ domainStores, ensureConfig, usage, provenance }));
  pi.registerTool(
    createCreateDomainTool({
      ensureConfig,
      onChanged: refreshStatus,
      userConfigPath: userConfigPath(agentDir),
    }),
  );
  pi.registerTool(createListDomainsTool({ layout: domainLayout, ensureConfig }));
  pi.registerTool(createListMemoriesTool({ domainStores, ensureConfig, usage, provenance }));
  registerMemoryCommand(pi, {
    domainStores,
    usage,
    provenance,
    quarantine,
    snapshots,
    changeLog,
    pendingWrites,
    onChanged: refreshStatus,
    ensureConfig,
    userConfigPath: userConfigPath(agentDir),
    onSessionDomainsChanged: async (domains, _ctx) => {
      ensureConfig();
      sessionDomains = domains;
      applyConfig(config);
    },
    dream: async (ctx) => {
      const active = ensureConfig();
      const model = active.dream?.model ?? null;
      if (model === null) {
        ctx.ui.notify(
          `[pi-dual-mem] Dream is disabled. Set "dream.model": {"provider":"...","id":"..."} in ${userConfigPath(agentDir)} to enable it.`,
          "info",
        );
        return;
      }
      if (dreamRunning) {
        ctx.ui.notify("[pi-dual-mem] Dream is already running.", "info");
        return;
      }
      dreamRunning = true;
      ctx.ui.notify(`[pi-dual-mem] Dream started using ${model.provider}/${model.id}.`, "info");
      void (async () => {
        try {
          const provider = (options.createDreamProvider ?? createPiDreamProvider)(ctx, model);
          await runDream({
            ctx,
            config: active,
            sessionDomains,
            domainStores,
            pendingWrites,
            changeLog,
            provenance,
            quarantine,
            usage,
            provider,
            modelLabel: `${model.provider}/${model.id}`,
            onChanged: refreshStatus,
          });
          await refreshStatus(ctx).catch(() => {});
        } catch (error) {
          ctx.ui.notify(
            `[pi-dual-mem] Dream failed: ${error instanceof Error ? error.message : String(error)}`,
            "warning",
          );
        } finally {
          dreamRunning = false;
        }
      })();
    },
  });
}

interface StatusLines {
  readonly collapsed: string;
  readonly expanded: string;
}

async function buildStatus(
  domainStores: DomainStores,
  ctx: ExtensionContext,
  indexLimit: number,
  pending: readonly PendingWrite[] = [],
): Promise<StatusLines> {
  try {
    const libraries = await domainStores.resolveAll(ctx);
    const states = await Promise.all(libraries.map(async (library) => library.store.read()));
    const usageByLocation = new Map(
      libraries.map((library, index) => [library.location, states[index]?.indexUsage ?? 0]),
    );
    const countsByLocation = new Map(
      libraries.map((library, index) => [library.location, states[index]?.entries.length ?? 0]),
    );
    const global = indexCapacity(usageByLocation.get("global") ?? 0, indexLimit).percent;
    const self = indexCapacity(usageByLocation.get("self") ?? 0, indexLimit).percent;
    const sharedLocations = [...usageByLocation.keys()].filter(
      (location) => location !== "global" && location !== "self",
    );
    const shared = sharedLocations.map((location) => usageByLocation.get(location) ?? 0);
    const parts = [styleUsage("mem G", global), styleUsage("S", self)];
    const countParts = [
      styleCount("mem G", countsByLocation.get("global") ?? 0),
      styleCount("S", countsByLocation.get("self") ?? 0),
    ];
    if (shared.length > 0) {
      const usageSum = shared.reduce((sum, value) => sum + value, 0);
      parts.push(styleUsage("D", indexCapacity(usageSum, indexLimit * shared.length).percent));
      const countSum = sharedLocations.reduce(
        (sum, location) => sum + (countsByLocation.get(location) ?? 0),
        0,
      );
      countParts.push(styleCount("D", countSum));
    }
    const separator = `\x1b[${MUTED_COLOR}m│\x1b[0m`;
    const dot = `\x1b[${MUTED_COLOR}m·\x1b[0m`;
    const badges = renderDomainBadges(libraries.map((library) => library.location));
    const domainCount = libraries.filter((library) => library.location !== "global").length;
    const pendingSuffix =
      pending.length === 0 ? "" : `  ${separator}  ${stylePending("pending", pending.length)}`;
    const pendingDetail =
      pending.length === 0
        ? ""
        : `  ${separator}  \x1b[${MUTED_COLOR}m${formatPendingSummary(pending)} · /dual-mem pending\x1b[0m`;
    return {
      collapsed: `${countParts.join(` ${dot} `)}  ${separator}  ${styleCount("domains", domainCount)}${pendingSuffix}`,
      expanded: `${parts.join(` ${dot} `)}  ${separator}  ${badges}${pendingDetail}`,
    };
  } catch {
    return { collapsed: "memory unavailable", expanded: "memory unavailable" };
  }
}

const MUTED_COLOR = "38;2;118;129;134";

/** Muted label with a usage percentage colored green, amber or red at 70% and 90%. */
function styleUsage(label: string, percent: number): string {
  const color =
    percent >= 90 ? "38;2;224;108;108" : percent >= 70 ? "38;2;222;141;90" : "38;2;104;183;141";
  return `\x1b[${MUTED_COLOR}m${label}\x1b[0m \x1b[${color}m${percent}%\x1b[0m`;
}

/** Muted label with a green entry count. */
function styleCount(label: string, count: number): string {
  return `\x1b[${MUTED_COLOR}m${label}\x1b[0m \x1b[38;2;104;183;141m${count}\x1b[0m`;
}

/** Muted label with an amber count for pending candidates awaiting review. */
function stylePending(label: string, count: number): string {
  return `\x1b[${MUTED_COLOR}m${label}\x1b[0m \x1b[38;2;222;141;90m${count}\x1b[0m`;
}

const DOMAIN_BADGE_COLORS = [
  "38;2;167;152;215",
  "38;2;105;173;208",
  "38;2;222;141;90",
  "38;2;93;179;186",
];

/** Colored badges naming this session's self and active shared domains. */
function renderDomainBadges(locations: readonly string[]): string {
  const badges = ["\x1b[38;2;104;183;141m● self\x1b[0m"];
  const shared = locations.filter((location) => location !== "global" && location !== "self");
  shared.forEach((name, index) => {
    const color = DOMAIN_BADGE_COLORS[index % DOMAIN_BADGE_COLORS.length] ?? "38;2;167;152;215";
    badges.push(`\x1b[${color}m● ${name}\x1b[0m`);
  });
  return `\x1b[${MUTED_COLOR}mdomains\x1b[0m  ${badges.join("  ")}`;
}
