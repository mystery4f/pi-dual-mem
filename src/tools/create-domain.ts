/**
 * `dual_mem_create_domain`: define a shared memory domain in the user config
 * file (`<agentDir>/pi-dual-mem.json`). The definition is what makes a domain name usable from every
 * project; creating it never touches a project's activation list. The tool and
 * `/dual-mem domain new` share the same write path, so both produce exactly the
 * same settings shape and both leave a `pi-dual-mem.json.bak` behind.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join } from "node:path";
import type { ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { DualMemConfig } from "../config.js";
import { addDomainDefinition } from "../config-writer.js";
import type { MemoryResult } from "../store.js";

export interface CreateDomainOptions {
  readonly ensureConfig: () => DualMemConfig;
  readonly onChanged?: (ctx: ExtensionContext) => Promise<void>;
  /** The user config file the definition is written to. */
  readonly userConfigPath: string;
}

const Parameters = Type.Object({
  name: Type.String({
    description:
      "Shared domain name: lowercase letters, digits and hyphens, starting with a letter (max 64 characters). Pick the subject area, not a repository name.",
  }),
  description: Type.String({
    description:
      "One sentence on what belongs in this domain. It is shown in the injected domain list, so state the scope, not the history.",
  }),
});

export function createCreateDomainTool(options: CreateDomainOptions): ToolDefinition {
  return {
    name: "dual_mem_create_domain",
    label: "Create memory domain",
    description:
      "Define a shared memory domain in the user config file. Use it when the user asks to start a domain for a subject area that spans repositories. Creating a domain does not activate it in any project: the project's .pi/pi-dual-mem.json domains list does that.",
    parameters: Parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const config = options.ensureConfig();
      const input = params as { name: string; description: string };
      const result = await addDomainDefinition({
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
              `Created domain "${value.name}" in ${value.configPath}.`,
              `Description: ${value.description}`,
              `Library: ${entriesDir}`,
              value.backupPath === undefined ? "" : `Backup: ${value.backupPath}`,
              "Settings are read at session start: the definition applies after a restart.",
              'Activate it in a project by adding its name to a "domains" array in that project\'s .pi/pi-dual-mem.json.',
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
