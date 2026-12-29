/**
 * Argument completion and subcommand help items for `/dual-mem`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { AutocompleteItem } from "@earendil-works/pi-tui";
import type { MemoryCommandOptions } from "./memory-options.js";

export function completeMemoryArgs(
  prefix: string,
  options: MemoryCommandOptions,
): AutocompleteItem[] | null {
  const parts = prefix.split(/\s+/);
  const trailing = /\s$/.test(prefix);
  const head = (trailing ? parts : parts.slice(0, -1)).filter(Boolean);
  const current = trailing ? "" : (parts.at(-1) ?? "");
  const pick = (items: AutocompleteItem[]): AutocompleteItem[] | null => {
    const matched = items.filter((item) => item.value.startsWith(current));
    return matched.length > 0 ? matched : null;
  };
  if (head.length === 0) return pick(SUBCOMMAND_ITEMS);
  if (head[0] === "show" && head.length === 1) return pick(showTargetItems(options));
  if (head[0] === "dream-view" && head.length === 1)
    return pick([
      { value: "full", label: "full", description: "Nightly curation transcript" },
      { value: "light", label: "light", description: "Session-end intake transcript" },
    ]);
  if (head[0] === "domain" && head.length === 1)
    return pick([{ value: "new", label: "new", description: "Define a shared domain" }]);
  if (head[0] === "captures" && head.length === 1)
    return pick([
      {
        value: "clear",
        label: "clear",
        description: "Clear active capture records after confirmation",
      },
    ]);
  if (head[0] === "captures" && head.length === 2 && head[1] === "clear")
    return pick([
      {
        value: "archive",
        label: "archive",
        description: "Also clear archived capture records",
      },
    ]);
  if (head[0] === "trash" && head.length === 1)
    return pick([
      { value: "list", label: "list", description: "List trashed entries across libraries" },
      {
        value: "restore",
        label: "restore",
        description: "Restore one trashed entry by name or trash file",
      },
      {
        value: "purge",
        label: "purge",
        description: "Permanently delete every trashed entry after confirmation",
      },
    ]);
  return null;
}

export const SUBCOMMAND_ITEMS: AutocompleteItem[] = [
  {
    value: "status",
    label: "status",
    description: "Per-library characters, tokens and entry counts",
  },
  {
    value: "show",
    label: "show",
    description: "Show injected prompt text: all | profile | global | self | <domain>",
  },
  {
    value: "domains",
    label: "domains",
    description: "Choose active shared domains for this session",
  },
  { value: "audit", label: "audit", description: "Check stores for inconsistent files" },
  {
    value: "doctor",
    label: "doctor",
    description: "Read-only health check: OK/WARN/FAIL findings with next steps",
  },
  {
    value: "conflicts",
    label: "conflicts",
    description: "Read-only list of unresolved Syncthing conflict copies",
  },
  {
    value: "search",
    label: "search",
    description: "Read-only search of global, active shared and self entries",
  },
  {
    value: "captures",
    label: "captures",
    description: "Read-only capture view: captures | captures clear [archive]",
  },
  { value: "refresh", label: "refresh", description: "Rebuild the injected snapshot now" },
  { value: "log", label: "log", description: "Recent change-log records" },
  { value: "undo", label: "undo", description: "Undo the latest change in this workspace" },
  {
    value: "memory",
    label: "memory",
    description: "Browse and delete memories in an interactive panel",
  },
  {
    value: "pending",
    label: "pending",
    description: "Review pending writes in an interactive panel",
  },
  {
    value: "dream-nightly",
    label: "dream-nightly",
    description:
      "Run one heavy nightly dream cycle [focus...]: full instructions, all tools and deterministic findings",
  },
  {
    value: "dream-session-end",
    label: "dream-session-end",
    description: "Run one light session-end dream cycle [focus...]; incremental intake only",
  },
  {
    value: "dream-say",
    label: "dream-say",
    description:
      "Append a message to the running dream; start a round with it when none is running",
  },
  {
    value: "dream-retry",
    label: "dream-retry",
    description: "Retry the last failed dream for this project",
  },
  {
    value: "dream-reset",
    label: "dream-reset",
    description:
      "Start a clean dream conversation for this project without a handoff; refuses while a dream run is active",
  },
  {
    value: "dream-view",
    label: "dream-view",
    description: "Browse durable dream transcripts read-only [full|light]",
  },
  {
    value: "dream-stats",
    label: "dream-stats",
    description: "Last 7 days of dream runs by mode: calls, failures, skips, candidates and models",
  },
  {
    value: "domain",
    label: "domain",
    description: "Manage domains: domain new|update <name> <description>",
  },
  {
    value: "config",
    label: "config",
    description: "Open the config panel",
  },
  {
    value: "config-fill",
    label: "config-fill",
    description: "Fill missing default values into the user config",
  },
  {
    value: "quarantine",
    label: "quarantine",
    description: "Review quarantined candidates: list | show <id> | delete <id>",
  },
  {
    value: "trash",
    label: "trash",
    description: "Inspect deleted entries: list | restore <name> | purge",
  },
  {
    value: "feedback",
    label: "feedback",
    description: "Read recent dream work-mode feedback",
  },
];

function showTargetItems(options: MemoryCommandOptions): AutocompleteItem[] {
  const config = options.ensureConfig?.();
  const names = Object.keys(config?.domainDefinitions ?? {});
  return [
    { value: "all", label: "all", description: "Every library" },
    { value: "profile", label: "profile", description: "Profile memory" },
    { value: "global", label: "global", description: "Global memory" },
    { value: "self", label: "self", description: "This project's self domain" },
    ...names.map((name) => ({ value: name, label: name, description: "Shared domain" })),
  ];
}
