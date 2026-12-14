/**
 * New v3 keys resolve with warnings, not throws: the four budget keys, the
 * domain definitions with their name rules and the default activation list.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DESCRIPTION_CHAR_LIMIT,
  DEFAULT_ENTRY_BODY_CHAR_LIMIT,
  DEFAULT_INDEX_CHAR_LIMIT,
  DEFAULT_INJECTION_CHAR_LIMIT,
  isValidDomainName,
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
    expect(config.indexCharLimit).toBe(DEFAULT_INDEX_CHAR_LIMIT);
    expect(config.injectionCharLimit).toBe(DEFAULT_INJECTION_CHAR_LIMIT);
    expect(config.entryBodyCharLimit).toBe(DEFAULT_ENTRY_BODY_CHAR_LIMIT);
    expect(config.descriptionCharLimit).toBe(DEFAULT_DESCRIPTION_CHAR_LIMIT);
    expect(config.domainDefinitions).toEqual({});
    expect(config.defaultDomains).toEqual([]);
    expect(config.warnings).toEqual([]);
  });

  it("warns and falls back for invalid limits", () => {
    const config = loadConfig({
      "pi-dual-mem": { indexCharLimit: 0, injectionCharLimit: "large" },
    });
    expect(config.indexCharLimit).toBe(DEFAULT_INDEX_CHAR_LIMIT);
    expect(config.injectionCharLimit).toBe(DEFAULT_INJECTION_CHAR_LIMIT);
    expect(config.warnings).toHaveLength(2);
  });

  it("defaults to automatic writes and no project overrides", () => {
    const config = loadConfig({});
    expect(config.writePolicy).toEqual({ global: "auto", domain: "auto", project: "auto" });
    expect(config.projectKey).toBeUndefined();
    expect(config.projectAliases).toEqual({});
    expect(config.defaultDomains).toEqual([]);
    expect(config.activeDomains).toEqual([]);
  });

  it("reads write policies and warns per invalid scope", () => {
    const config = loadConfig({
      "pi-dual-mem": { writePolicy: { global: "confirm", project: "sometimes" } },
    });
    expect(config.writePolicy).toEqual({ global: "confirm", domain: "auto", project: "auto" });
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
  it("reads domain definitions and rejects invalid ones", () => {
    const config = loadConfig({
      "pi-dual-mem": {
        domainDefinitions: {
          "pi-plugin": "Building pi extensions and plugins",
          self: "reserved name",
          Upper: "invalid name",
          empty: "  ",
        },
      },
    });
    expect(config.domainDefinitions).toEqual({
      "pi-plugin": { name: "pi-plugin", description: "Building pi extensions and plugins" },
    });
    expect(config.warnings).toHaveLength(3);
  });

  it("reads defaultDomains with deduplication and order kept", () => {
    const config = loadConfig({
      "pi-dual-mem": { defaultDomains: ["git", "pi-plugin", "git", ""] },
    });
    expect(config.defaultDomains).toEqual(["git", "pi-plugin"]);
    expect(config.warnings).toHaveLength(1);
  });

  it("validates domain names against the pattern and reserved list", () => {
    expect(isValidDomainName("pi-plugin")).toBe(true);
    expect(isValidDomainName("git")).toBe(true);
    expect(isValidDomainName("self")).toBe(false);
    expect(isValidDomainName("global")).toBe(false);
    expect(isValidDomainName("Upper")).toBe(false);
    expect(isValidDomainName("has space")).toBe(false);
    expect(isValidDomainName("")).toBe(false);
    expect(isValidDomainName("-lead")).toBe(false);
    expect(isValidDomainName(`a${"b".repeat(64)}`)).toBe(false);
    expect(isValidDomainName(`a${"b".repeat(63)}`)).toBe(true);
  });
});
