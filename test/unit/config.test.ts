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

  it("defaults to automatic writes and no project overrides", () => {
    const config = loadConfig({});
    expect(config.writePolicy).toEqual({ global: "auto", project: "auto" });
    expect(config.projectKey).toBeUndefined();
    expect(config.projectAliases).toEqual({});
  });

  it("reads write policies and warns per invalid scope", () => {
    const config = loadConfig({
      "pi-dual-mem": { writePolicy: { global: "confirm", project: "sometimes" } },
    });
    expect(config.writePolicy).toEqual({ global: "confirm", project: "auto" });
    expect(config.warnings.some((warning) => warning.includes("writePolicy.project"))).toBe(true);
  });

  it("reads a manual project key and aliases", () => {
    const config = loadConfig({
      "pi-dual-mem": {
        projectKey: "shared",
        projectAliases: { "github.com/acme/old": "shared" },
      },
    });
    expect(config.projectKey).toBe("shared");
    expect(config.projectAliases).toEqual({ "github.com/acme/old": "shared" });
  });

  it("warns and falls back for invalid project overrides", () => {
    const config = loadConfig({
      "pi-dual-mem": { projectKey: 42, projectAliases: ["nope"] },
    });
    expect(config.projectKey).toBeUndefined();
    expect(config.projectAliases).toEqual({});
    expect(config.warnings).toHaveLength(2);
  });
});
