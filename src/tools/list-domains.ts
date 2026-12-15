/**
 * `dual_mem_list_domains`: the memory domains defined in the user settings,
 * whether the current project activates each one, and how many entries its
 * library holds. It is the one call that explains "why is nothing here" on a
 * fresh project: the domains exist, the activation list is what is empty.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join } from "node:path";
import type { ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { BUILT_IN_DOMAINS } from "../builtin-domains.js";
import { formatIndexCapacity } from "../capacity.js";
import type { DualMemConfig } from "../config.js";
import type { DomainLayout } from "../domain-store.js";
import { EntryStore } from "../entry-store.js";

export interface ListDomainsOptions {
  readonly layout: DomainLayout;
  readonly ensureConfig: () => DualMemConfig;
}

interface DomainRow {
  readonly name: string;
  readonly description?: string;
  readonly active: boolean;
  readonly builtIn: boolean;
  readonly entries: number;
  readonly indexUsage: number;
  readonly path: string;
  readonly error?: string;
}

export function createListDomainsTool(options: ListDomainsOptions): ToolDefinition {
  return {
    name: "dual_mem_list_domains",
    label: "List memory domains",
    description:
      "List the shared memory domains defined in the user settings, each marked as active or inactive for the current project and as built-in when it ships with the plugin, with its entry count, index usage against the index character limit, and library path. Use it before telling the user that no domain covers their topic; for usage across global, self and every active shared domain, call dual_mem_read with no arguments.",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx: ExtensionContext) {
      const config = options.ensureConfig();
      const resolved = await options.layout.resolve(ctx.cwd);
      const activeNames = new Set(resolved.shared.map((shared) => shared.name));
      const rows: DomainRow[] = [];
      const builtInNames = new Set(BUILT_IN_DOMAINS.map((domain) => domain.name));
      for (const definition of Object.values(config.domainDefinitions)) {
        const path = join(config.dataDir, "domains", "shared", definition.name, "entries");
        const active = activeNames.has(definition.name);
        let entries = 0;
        let indexUsage = 0;
        let error: string | undefined;
        if (active) {
          const shared = resolved.shared.find((candidate) => candidate.name === definition.name);
          try {
            const state = shared === undefined ? undefined : await shared.store.read();
            entries = state?.entries.length ?? 0;
            indexUsage = state?.indexUsage ?? 0;
          } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
          }
        } else {
          try {
            const state = await new EntryStore({
              dir: path,
              bodyLimit: config.entryBodyCharLimit,
              descriptionLimit: config.descriptionCharLimit,
              indexLimit: config.indexCharLimit,
            }).read();
            entries = state.entries.length;
            indexUsage = state.indexUsage;
          } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
          }
        }
        rows.push({
          name: definition.name,
          ...(definition.description === undefined ? {} : { description: definition.description }),
          active,
          builtIn: builtInNames.has(definition.name),
          entries,
          indexUsage,
          path,
          ...(error === undefined ? {} : { error }),
        });
      }
      rows.sort((left, right) => left.name.localeCompare(right.name));
      const lines = [
        `domains defined: ${rows.length}`,
        ...rows.map(
          (row) =>
            `${row.active ? "active  " : "inactive"} ${row.name}${row.builtIn ? " [built-in]" : ""}${row.description === undefined ? "" : ` — ${row.description}`} (${row.entries} entries)${row.error === undefined ? `, index ${formatIndexCapacity(row.indexUsage, config.indexCharLimit)}` : ""}\n  ${row.path}${row.error === undefined ? "" : `\n  error: ${row.error}`}`,
        ),
        rows.length === 0
          ? "No shared domain is defined yet. Use dual_mem_create_domain to define one."
          : `activated in this project: ${resolved.shared.length === 0 ? "(none)" : resolved.shared.map((shared) => shared.name).join(", ")}`,
      ];
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: { ok: true, domains: rows, active: [...activeNames] },
      };
    },
  };
}
