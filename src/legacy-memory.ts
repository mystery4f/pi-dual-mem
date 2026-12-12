/**
 * Detection for old memory plugins that would run alongside pi-dual-mem.
 * Only the tools declared to the model matter: a plugin can be installed but
 * inactive, which is fine; active `memory` / `memory_*` tools mean two memory
 * systems would inject and write at the same time.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
const LEGACY_MEMORY_TOOL = "memory";
const LEGACY_MEMORY_PREFIX = "memory_";

/** Active tool names owned by the old memory plugins. */
export function findLegacyMemoryTools(activeTools: readonly string[]): string[] {
  return activeTools
    .filter((name) => name === LEGACY_MEMORY_TOOL || name.startsWith(LEGACY_MEMORY_PREFIX))
    .sort();
}

/** User-facing warning with the exact stop procedure. */
export function legacyMemoryWarning(tools: readonly string[]): string {
  return [
    `Legacy memory tools are still enabled: ${tools.join(", ")}.`,
    "Disable the old memory plugin before using pi-dual-mem:",
    "  bullet open /tools and untick every memory tool;",
    '  bullet remove npm:@amaster.ai/pi-memory and npm:@yandy0725/pi-memory from "packages" in settings.json;',
    "  bullet restart pi.",
    "Running both plugins duplicates memory injection and writes, and their scope semantics differ.",
  ]
    .join("\n")
    .replaceAll("  bullet ", "  - ");
}
