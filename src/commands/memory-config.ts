/**
 * Configuration and domain setup handlers for `/dual-mem`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
  addDomainDefinition,
  fillConfigDefaults,
  loadConfigDraft,
  saveConfigDraft,
  updateDomainDefinition,
} from "../config-writer.js";
import {
  persistSessionDomains,
  readSessionDomains,
  resolveActiveDomains,
} from "../session-domains.js";
import { ConfigPanel, type ConfigPanelResult } from "../ui/config-panel.js";
import { buildDomainSelectorItems, DomainSelector } from "../ui/domain-selector.js";
import type { MemoryCommandOptions } from "./memory-options.js";

export async function selectSessionDomains(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const config = options.ensureConfig?.();
  if (config === undefined) {
    ctx.ui.notify("Domain settings are unavailable; no changes were made.", "warning");
    return;
  }
  const current = readSessionDomains(
    ctx.sessionManager.getBranch(),
    ctx.sessionManager.getSessionId(),
  );
  const items = buildDomainSelectorItems(config, current);
  const selected = await ctx.ui.custom<readonly string[] | null>(
    (_tui, theme, keybindings, done) => new DomainSelector(theme, keybindings, items, done),
  );
  if (selected === null) {
    ctx.ui.notify("Domain selection cancelled; no changes were made.", "info");
    return;
  }
  const active = resolveActiveDomains(config, selected);
  persistSessionDomains(pi, ctx, active);
  await options.onSessionDomainsChanged?.(active, ctx);
  await options.snapshots.refresh(ctx);
  await options.onChanged?.(ctx);
  ctx.ui.notify(
    `Session domains updated: ${active.length === 0 ? "none" : active.join(", ")}. It takes effect in the next turn.`,
    "info",
  );
}

export async function createDomain(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  name: string,
  description: string,
): Promise<void> {
  if (options.userConfigPath === undefined) {
    ctx.ui.notify("No user config file is configured; the domain was not created.", "error");
    return;
  }
  const result = await addDomainDefinition({
    name,
    description,
    configPath: options.userConfigPath,
  });
  if (!result.ok) {
    ctx.ui.notify(result.message, "error");
    return;
  }
  const config = options.ensureConfig?.();
  await options.onChanged?.(ctx);
  const lines = [
    `Created domain "${result.value.name}".`,
    `Description: ${result.value.description}`,
    `Config: ${result.value.configPath}`,
    config === undefined
      ? ""
      : `Library: ${join(config.dataDir, "domains", "shared", result.value.name, "entries")}`,
    result.value.backupPath === undefined ? "" : `Backup: ${result.value.backupPath}`,
    "Settings are read at session start: the definition applies after a restart.",
    'Activate it in a project with a "domains" array in that project\'s .pi/pi-dual-mem.json.',
  ].filter((line) => line !== "");
  ctx.ui.notify(lines.join("\n"), "info");
}

export async function updateDomain(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
  name: string,
  description: string,
): Promise<void> {
  if (options.userConfigPath === undefined) {
    ctx.ui.notify("No user config file is configured; the domain was not updated.", "error");
    return;
  }
  const result = await updateDomainDefinition({
    name,
    description,
    configPath: options.userConfigPath,
  });
  if (!result.ok) {
    ctx.ui.notify(result.message, "error");
    return;
  }
  const config = options.ensureConfig?.();
  await options.onChanged?.(ctx);
  const lines = [
    `Updated domain "${result.value.name}".`,
    `Description: ${result.value.description}`,
    `Config: ${result.value.configPath}`,
    config === undefined
      ? ""
      : `Library: ${join(config.dataDir, "domains", "shared", result.value.name, "entries")}`,
    result.value.backupPath === undefined ? "" : `Backup: ${result.value.backupPath}`,
    "Settings are read at session start: the new description applies after a restart.",
  ].filter((line) => line !== "");
  ctx.ui.notify(lines.join("\n"), "info");
}

export async function openConfigPanel(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  if (options.userConfigPath === undefined) {
    ctx.ui.notify("No user config file is configured; the panel was not opened.", "error");
    return;
  }
  const configPath = options.userConfigPath;
  const loaded = await loadConfigDraft(configPath);
  if (!loaded.ok) {
    ctx.ui.notify(loaded.message, "error");
    return;
  }
  let result: ConfigPanelResult;
  try {
    result = await ctx.ui.custom<ConfigPanelResult>(
      (tui, theme, keybindings, done) =>
        new ConfigPanel({
          theme,
          keybindings,
          configPath,
          document: loaded.value.document,
          requestRender: () =>
            (tui as unknown as { requestRender?: () => void } | undefined)?.requestRender?.(),
          save: async (document) => {
            const saved = await saveConfigDraft({ configPath, document });
            if (saved.ok) {
              try {
                options.ensureConfig?.();
                await options.snapshots.refresh(ctx);
                await options.onChanged?.(ctx);
              } catch (error) {
                ctx.ui.notify(
                  `Config saved, but live refresh failed: ${error instanceof Error ? error.message : String(error)}`,
                  "warning",
                );
              }
            }
            return saved;
          },
          done,
        }),
    );
  } catch (error) {
    ctx.ui.notify(
      `Could not open the config panel: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
    return;
  }
  if (result.saved && result.discarded) {
    ctx.ui.notify(
      `Config was saved earlier, but later unsaved changes were discarded: ${configPath}`,
      "info",
    );
    return;
  }
  if (result.saved) {
    const lines = [
      result.changed ? `Saved config: ${configPath}` : `Config already up to date: ${configPath}`,
    ];
    if (result.changed && result.backupPath !== undefined)
      lines.push(`Backup: ${result.backupPath}`);
    ctx.ui.notify(lines.join("\n"), "info");
    return;
  }
  if (result.discarded) ctx.ui.notify("Config changes discarded.", "info");
}

export async function fillConfigDefaultsCommand(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  if (options.userConfigPath === undefined) {
    ctx.ui.notify("No user config file is configured; no defaults were written.", "error");
    return;
  }
  const result = await fillConfigDefaults({ configPath: options.userConfigPath });
  if (!result.ok) {
    ctx.ui.notify(result.message, "error");
    return;
  }
  const { configPath, addedKeys, backupPath } = result.value;
  if (addedKeys.length === 0) {
    ctx.ui.notify(`Config already has every default key: ${configPath}`, "info");
    return;
  }
  const lines = [
    `Filled ${addedKeys.length} missing config ${addedKeys.length === 1 ? "key" : "keys"} in ${configPath}.`,
    `Added: ${addedKeys.join(", ")}`,
  ];
  if (backupPath !== undefined) lines.push(`Backup: ${backupPath}`);
  ctx.ui.notify(lines.join("\n"), "info");
}
