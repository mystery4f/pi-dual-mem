/**
 * `dual_mem_update_domain`: change one shared memory domain's description in
 * the user config file (`<agentDir>/pi-dual-mem.json`). It works for a domain
 * defined in the file and for a built-in domain: a user definition of the same
 * name replaces the built-in description. Validation, locking and backup rules
 * match `dual_mem_create_domain`, and `/dual-mem domain update` shares the same
 * write path.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join } from "node:path";
import type { ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { DualMemConfig } from "../config.js";
import { updateDomainDefinition } from "../config-writer.js";
import type { MemoryResult } from "../store.js";

export interface UpdateDomainOptions {
  readonly ensureConfig: () => DualMemConfig;
  readonly onChanged?: (ctx: ExtensionContext) => Promise<void>;
  /** The user config file the definition is written to. */
  readonly userConfigPath: string;
}

const Parameters = Type.Object({
  name: Type.String({
    description:
      "Shared domain name to change: lowercase letters, digits and hyphens, starting with a letter. A built-in domain name is accepted and gets a user definition replacing the built-in description.",
  }),
  description: Type.String({
    description:
      "New one-sentence description of what belongs in this domain. It is shown in the injected domain list, so state the scope, not the history.",
  }),
});

export function createUpdateDomainTool(options: UpdateDomainOptions): ToolDefinition {
  return {
    name: "dual_mem_update_domain",
    label: "Update memory domain",
    description:
      "Change the description of a shared memory domain in the user config file (a domain defined there or a built-in one). Use it when a domain's description no longer says what belongs in it. Creating a new domain is dual_mem_create_domain.",
    parameters: Parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const config = options.ensureConfig();
      const input = params as { name: string; description: string };
      const result = await updateDomainDefinition({
        name: input.name,
        description: input.description,
        configPath: options.userConfigPath,
      });
      if (!result.ok) return failureResult(result);
      const value = result.value;
      const entriesDir = join(config.dataDir, "domains", "shared", value.name, "entries");
      await options.onChanged?.(ctx);
      return {
        content: [
          {
            type: "text",
            text: [
              `Updated domain "${value.name}" in ${value.configPath}.`,
              `Description: ${value.description}`,
              `Library: ${entriesDir}`,
              value.backupPath === undefined ? "" : `Backup: ${value.backupPath}`,
              "Settings are read at session start: the new description applies after a restart.",
            ]
              .filter((line) => line !== "")
              .join("\n"),
          },
        ],
        details: { ok: true, ...value, entriesDir },
      };
    },
  };
}

function failureResult(result: Extract<MemoryResult<unknown>, { ok: false }>) {
  return {
    content: [{ type: "text" as const, text: result.message }],
    isError: true,
    details: { ok: false, code: result.code, message: result.message },
  };
}
