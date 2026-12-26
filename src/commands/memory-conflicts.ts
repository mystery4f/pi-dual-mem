/**
 * `/dual-mem conflicts`: read-only listing of unresolved Syncthing conflict
 * copies across the review store, legacy bundle files and every entry library.
 * Resolving a conflict happens in `/dual-mem pending` (review items) or by hand
 * (entry Markdown bodies are never merged automatically).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { listLegacyActiveBundles } from "../bundle-store.js";
import { resolveCaptureProject } from "../capture-observation.js";
import { oneLine } from "../display-text.js";
import { createDomainStores } from "../domain-stores.js";
import type { MemoryCommandOptions } from "./memory-options.js";

function locationLabel(location: string): string {
  if (location === "profile" || location === "global") return location;
  if (location === "self") return "self domain";
  return `shared domain ${location}`;
}

/** Read-only report of every unresolved Syncthing conflict for this project. */
export async function showConflictsCommand(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const config = options.loadDoctorConfig?.(ctx.cwd);
  if (config === undefined) {
    ctx.ui.notify("Conflicts are unavailable; no data directory is configured.", "warning");
    return;
  }
  const resolved = await resolveCaptureProject(ctx.cwd, {
    projectKey: config.projectKey,
    aliases: config.projectAliases,
  }).catch(() => undefined);
  const projectKey = resolved?.projectKey;
  if (projectKey === undefined) {
    ctx.ui.notify("Conflicts are unavailable; could not resolve the project key.", "warning");
    return;
  }
  const lines: string[] = [];
  let total = 0;
  if (options.reviewStore !== undefined) {
    const listing = await options.reviewStore
      .listDetailed(projectKey, { readOnly: true })
      .catch(() => undefined);
    for (const conflict of listing?.conflicts ?? []) {
      total += 1;
      lines.push(
        `- review ${conflict.id} [${conflict.directory}] ${oneLine(conflict.reason)}`,
        `  canonical: ${conflict.canonicalPath}`,
        `  copies: ${conflict.copies.map((copy) => copy.name).join(", ")}`,
        "  next: /dual-mem pending (y keeps canonical, r keeps the copy)",
      );
    }
    const legacy = await listLegacyActiveBundles(config.dataDir, projectKey).catch(() => undefined);
    for (const conflict of legacy?.conflicts ?? []) {
      total += 1;
      lines.push(
        `- legacy bundle ${conflict.id} ${oneLine(conflict.reason)}`,
        `  canonical: ${conflict.canonicalPath}`,
        `  copies: ${conflict.copies.join(", ")}`,
        "  next: inspect both files and keep the one you want",
      );
    }
  }
  const { stores } = createDomainStores(config);
  const { libraries } = stores.inspectLibraries(projectKey);
  for (const library of libraries) {
    const state = await library.store.read().catch(() => undefined);
    for (const conflict of state?.conflicts ?? []) {
      total += 1;
      lines.push(
        `- entry ${locationLabel(library.location)} ${oneLine(conflict.reason)}`,
        `  canonical: ${conflict.file}`,
        `  copies: ${conflict.copies.join(", ")}`,
        "  next: entry bodies are never merged; keep one file by hand",
      );
    }
  }
  if (total === 0) {
    ctx.ui.notify("No unresolved Syncthing conflicts.", "info");
    return;
  }
  ctx.ui.notify([`sync conflicts: ${total}`, ...lines].join("\n"), "warning");
}
