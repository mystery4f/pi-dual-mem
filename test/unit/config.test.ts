/**
 * `dataDir` must use shell `~` semantics (the user's home), not the agent
 * directory, and broken setting values must fall back without throwing.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_GLOBAL_CHAR_LIMIT,
  DEFAULT_PROJECT_CHAR_LIMIT,
  loadConfig,
} from "../../src/config.js";

describe("loadConfig", () => {
  it("expands ~ and ~/x against the user's home directory", () => {
    const home = loadConfig({ "pi-dual-mem": { dataDir: "~" } });
    expect(home.dataDir).toBe(homedir());
    const nested = loadConfig({ "pi-dual-mem": { dataDir: "~/pi-dual-mem-data" } });
    expect(nested.dataDir).toBe(join(homedir(), "pi-dual-mem-data"));
    const windowsStyle = loadConfig({ "pi-dual-mem": { dataDir: "~\\pi-dual-mem-data" } });
    expect(windowsStyle.dataDir).toBe(join(homedir(), "pi-dual-mem-data"));
  });

  it("uses the documented defaults when no settings are present", () => {
    const config = loadConfig({});
    expect(config.globalCharLimit).toBe(DEFAULT_GLOBAL_CHAR_LIMIT);
    expect(config.projectCharLimit).toBe(DEFAULT_PROJECT_CHAR_LIMIT);
    expect(config.warnings).toEqual([]);
  });

  it("warns and falls back for invalid limits", () => {
    const config = loadConfig({ "pi-dual-mem": { globalCharLimit: 0, projectCharLimit: "large" } });
    expect(config.globalCharLimit).toBe(DEFAULT_GLOBAL_CHAR_LIMIT);
    expect(config.projectCharLimit).toBe(DEFAULT_PROJECT_CHAR_LIMIT);
    expect(config.warnings).toHaveLength(2);
  });
});
