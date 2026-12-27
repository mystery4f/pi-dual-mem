/**
 * Config resolution: the four budget keys, domain definitions with their name
 * rules, the activation list, and the two files the plugin owns
 * (`pi-dual-mem.json` at user and project level).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_DESCRIPTION_CHAR_LIMIT,
  DEFAULT_ENTRY_BODY_CHAR_LIMIT,
  DEFAULT_INDEX_CHAR_LIMIT,
  DEFAULT_INJECTION_CHAR_LIMIT,
  defaultUserConfig,
  isValidDomainName,
  legacySettingsWarning,
  loadConfig,
  resolveConfig,
  userConfigPath,
} from "../../src/config.js";

describe("resolveConfig", () => {
  it("expands ~ and ~/x against the user's home directory", () => {
    const home = resolveConfig({ dataDir: "~" });
    expect(home.dataDir).toBe(homedir());
    const nested = resolveConfig({ dataDir: "~/pi-dual-mem-data" });
    expect(nested.dataDir).toBe(join(homedir(), "pi-dual-mem-data"));
    const windowsStyle = resolveConfig({ dataDir: "~\\pi-dual-mem-data" });
    expect(windowsStyle.dataDir).toBe(join(homedir(), "pi-dual-mem-data"));
    const portable = resolveConfig({ dataDir: "~/.pi/agent/dual-mem" });
    expect(portable.dataDir).toBe(join(homedir(), ".pi", "agent", "dual-mem"));
  });

  it("uses the documented defaults when no settings are present", () => {
    const config = resolveConfig({});
    expect(config.indexCharLimit).toBe(DEFAULT_INDEX_CHAR_LIMIT);
    expect(config.injectionCharLimit).toBe(DEFAULT_INJECTION_CHAR_LIMIT);
    expect(config.entryBodyCharLimit).toBe(DEFAULT_ENTRY_BODY_CHAR_LIMIT);
    expect(config.descriptionCharLimit).toBe(DEFAULT_DESCRIPTION_CHAR_LIMIT);
    expect(config.domainDefinitions).toEqual({});
    expect(config.defaultDomains).toEqual([]);
    expect(config.warnings).toEqual([]);
  });

  it("warns and falls back for invalid limits", () => {
    const config = resolveConfig({ limits: { index: 0, injection: "large" } });
    expect(config.indexCharLimit).toBe(DEFAULT_INDEX_CHAR_LIMIT);
    expect(config.injectionCharLimit).toBe(DEFAULT_INJECTION_CHAR_LIMIT);
    expect(config.warnings).toHaveLength(2);
  });

  it("defaults to automatic writes and no project overrides", () => {
    const config = resolveConfig({});
    expect(config.writePolicy).toEqual({
      global: "auto",
      domain: "auto",
      profile: "confirm",
      project: "auto",
    });
    expect(config.projectKey).toBeUndefined();
    expect(config.projectAliases).toEqual({});
    expect(config.defaultDomains).toEqual([]);
    expect(config.activeDomains).toEqual([]);
  });

  it("reads write policies and warns per invalid scope", () => {
    const config = resolveConfig({ writePolicy: { global: "confirm", domain: "sometimes" } });
    expect(config.writePolicy).toEqual({
      global: "confirm",
      domain: "auto",
      profile: "confirm",
      project: "auto",
    });
    expect(config.warnings.some((warning) => warning.includes("writePolicy.domain"))).toBe(true);
  });

  it("applies the v1.1 self/project write-policy keys to the domain library", () => {
    expect(resolveConfig({ writePolicy: { project: "off" } }).writePolicy.domain).toBe("off");
    expect(resolveConfig({ writePolicy: { self: "confirm" } }).writePolicy.domain).toBe("confirm");
  });

  it("reads a manual project key and aliases", () => {
    const config = resolveConfig({
      project: {
        key: "shared",
        aliases: { "github.com/acme/old": "shared" },
      },
    });
    expect(config.projectKey).toBe("shared");
    expect(config.projectAliases).toEqual({ "github.com/acme/old": "shared" });
  });

  it("warns and falls back for invalid project overrides", () => {
    const config = resolveConfig({ project: { key: 42, aliases: ["nope"] } });
    expect(config.projectKey).toBeUndefined();
    expect(config.projectAliases).toEqual({});
    expect(config.warnings).toHaveLength(2);
  });

  it("reads domain definitions and rejects invalid ones", () => {
    const config = resolveConfig({
      domains: {
        definitions: {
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
    const config = resolveConfig({ domains: { defaults: ["git", "pi-plugin", "git", ""] } });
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

  it("defaults to no semantic provider", () => {
    const config = resolveConfig({});
    expect(config.semantic).toEqual({ provider: null });
    expect(config.warnings).toEqual([]);
  });

  it("reads a semantic provider command and string args", () => {
    const config = resolveConfig({
      semantic: { provider: { command: "node", args: ["embed.js"] } },
    });
    expect(config.semantic).toEqual({
      provider: { command: "node", args: ["embed.js"] },
    });
    expect(config.warnings).toEqual([]);
  });

  it("warns and falls back to null for invalid semantic providers", () => {
    for (const value of [
      { command: "" },
      { command: "node", args: [1] },
      { command: "node", extra: true },
      "node",
    ]) {
      const config = resolveConfig({ semantic: { provider: value } });
      expect(config.semantic).toEqual({ provider: null });
      expect(config.warnings.some((warning) => warning.includes("semantic.provider"))).toBe(true);
    }
  });
});

describe("capture config", () => {
  it("defaults every grouped capture switch off and accepts booleans", () => {
    expect(resolveConfig({}).capture).toEqual({
      assistant: false,
      thinking: false,
      window: 120,
      toolCalls: { enabled: false, paths: false, failures: false },
    });
    expect(
      resolveConfig({
        capture: {
          assistant: true,
          thinking: true,
          window: 300,
          toolCalls: { enabled: true, paths: true, failures: true },
        },
      }).capture,
    ).toEqual({
      assistant: true,
      thinking: true,
      window: 300,
      toolCalls: { enabled: true, paths: true, failures: true },
    });
    expect(
      resolveConfig({ capture: { assistant: "yes", thinking: 1, window: 0 } }).capture,
    ).toEqual({
      assistant: false,
      thinking: false,
      window: 120,
      toolCalls: { enabled: false, paths: false, failures: false },
    });
    const invalid = resolveConfig({ capture: { window: 0 } });
    expect(invalid.capture?.window).toBe(120);
    expect(invalid.warnings.some((warning) => warning.includes("capture.window"))).toBe(true);
  });
  it("warns and falls back when capture or toolCalls is not an object", () => {
    const notObject = resolveConfig({ capture: "on" });
    expect(notObject.capture).toEqual({
      assistant: false,
      thinking: false,
      window: 120,
      toolCalls: { enabled: false, paths: false, failures: false },
    });
    expect(notObject.warnings.some((warning) => warning.includes('"capture"'))).toBe(true);
    const badToolCalls = resolveConfig({ capture: { toolCalls: { enabled: "yes" } } });
    expect(badToolCalls.capture?.toolCalls).toEqual({
      enabled: false,
      paths: false,
      failures: false,
    });
    expect(
      badToolCalls.warnings.some((warning) => warning.includes("capture.toolCalls.enabled")),
    ).toBe(true);
    const badGroup = resolveConfig({ capture: { toolCalls: [] } });
    expect(badGroup.warnings.some((warning) => warning.includes('"capture.toolCalls"'))).toBe(true);
  });
  it("ignores the removed flat capture.* keys", () => {
    const config = resolveConfig({ "capture.assistant": true, "capture.window": 300 });
    expect(config.capture).toEqual({
      assistant: false,
      thinking: false,
      window: 120,
      toolCalls: { enabled: false, paths: false, failures: false },
    });
  });
});
describe("nightly dream config", () => {
  it("defaults nightly dreaming off at 03:00", () => {
    expect(resolveConfig({}).dream).toEqual({
      model: null,
      nightly: { enabled: false, at: "03:00" },
      sessionEnd: { enabled: false },
      dailyCallLimit: 10,
      candidateSummaryWindow: 120,
    });
  });

  it("reads an enabled schedule when a dream model is configured", () => {
    const config = resolveConfig({
      dream: {
        model: { provider: "test", id: "dream-1" },
        nightly: { enabled: true, at: "04:30" },
      },
    });
    expect(config.dream?.model).toEqual({ provider: "test", id: "dream-1" });
    expect(config.dream?.nightly).toEqual({ enabled: true, at: "04:30" });
    expect(config.warnings).toEqual([]);
  });

  it("disables nightly dreaming without a model and rejects invalid times", () => {
    const noModel = resolveConfig({ dream: { nightly: { enabled: true } } });
    expect(noModel.dream?.nightly).toEqual({ enabled: false, at: "03:00" });
    expect(noModel.warnings.some((warning) => warning.includes("dream.nightly"))).toBe(true);
    const badTime = resolveConfig({
      dream: {
        model: { provider: "test", id: "dream-1" },
        nightly: { enabled: true, at: "3:00" },
      },
    });
    expect(badTime.dream?.nightly).toEqual({ enabled: false, at: "03:00" });
    expect(badTime.warnings.some((warning) => warning.includes("dream.nightly"))).toBe(true);
  });

  it("defaults the daily call limit and reads a configured positive integer", () => {
    expect(resolveConfig({}).dream?.dailyCallLimit).toBe(10);
    expect(resolveConfig({ dream: { dailyCallLimit: 3 } }).dream?.dailyCallLimit).toBe(3);
    for (const bad of [0, -1, 1.5, "10"]) {
      const invalid = resolveConfig({ dream: { dailyCallLimit: bad } });
      expect(invalid.dream?.dailyCallLimit).toBe(10);
      expect(invalid.warnings.some((warning) => warning.includes("dream.dailyCallLimit"))).toBe(
        true,
      );
    }
  });
  it("defaults the candidate summary window and reads a configured positive integer", () => {
    expect(resolveConfig({}).dream?.candidateSummaryWindow).toBe(120);
    expect(
      resolveConfig({ dream: { candidateSummaryWindow: 300 } }).dream?.candidateSummaryWindow,
    ).toBe(300);
    const invalid = resolveConfig({ dream: { candidateSummaryWindow: "large" } });
    expect(invalid.dream?.candidateSummaryWindow).toBe(120);
    expect(
      invalid.warnings.some((warning) => warning.includes("dream.candidateSummaryWindow")),
    ).toBe(true);
  });
});

describe("session-end dream config", () => {
  it("defaults off and enables only with a dream model", () => {
    expect(resolveConfig({}).dream?.sessionEnd).toEqual({ enabled: false });
    const enabled = resolveConfig({
      dream: {
        model: { provider: "test", id: "dream-1" },
        sessionEnd: { enabled: true },
      },
    });
    expect(enabled.dream?.sessionEnd).toEqual({ enabled: true });
    expect(enabled.warnings).toEqual([]);
    const withoutModel = resolveConfig({ dream: { sessionEnd: { enabled: true } } });
    expect(withoutModel.dream?.sessionEnd).toEqual({ enabled: false });
    expect(withoutModel.warnings.some((warning) => warning.includes("dream.sessionEnd"))).toBe(
      true,
    );
  });

  it("rejects invalid session-end shapes and extra keys", () => {
    const invalid = resolveConfig({
      dream: {
        model: { provider: "test", id: "dream-1" },
        sessionEnd: { enabled: true, debounceMs: 5 },
      },
    });
    expect(invalid.dream?.sessionEnd).toEqual({ enabled: false });
    expect(invalid.warnings.some((warning) => warning.includes("dream.sessionEnd"))).toBe(true);
  });
});

describe("removed durable dream config", () => {
  it("ignores the removed dream.durable switch without crashing", () => {
    const config = resolveConfig({
      dream: {
        model: { provider: "test", id: "dream-1" },
        durable: { enabled: false },
      },
    });
    expect(config.dream?.model).toEqual({ provider: "test", id: "dream-1" });
    expect(config.dream).not.toHaveProperty("durable");
    expect(config.warnings).toEqual([]);
  });
});
describe("debug config", () => {
  it("defaults off with the log file inside the data directory", () => {
    const dataDir = join(tmpdir(), "pi-dual-mem-debug-config");
    const config = resolveConfig({ dataDir });
    expect(config.debug).toEqual({ enabled: false, path: join(dataDir, "debug.log") });
  });

  it("reads enabled and expands ~ in the log path", () => {
    const config = resolveConfig({ debug: { enabled: true, path: "~/logs/debug.log" } });
    expect(config.debug.enabled).toBe(true);
    expect(config.debug.path).toBe(join(homedir(), "logs", "debug.log"));
  });

  it("warns and falls back when debug.path is not a non-empty string", () => {
    const dataDir = join(tmpdir(), "pi-dual-mem-debug-config");
    const config = resolveConfig({ dataDir, debug: { path: 42 } });
    expect(config.debug.enabled).toBe(false);
    expect(config.debug.path).toBe(join(dataDir, "debug.log"));
    expect(config.warnings.some((warning) => warning.includes('"debug.path"'))).toBe(true);
  });
});

describe("loadConfig files", () => {
  let root: string;
  let agentDir: string;
  let projectDir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "pi-dual-mem-config-"));
    agentDir = join(root, "agent");
    projectDir = join(root, "project");
    await mkdir(agentDir, { recursive: true });
    await mkdir(join(projectDir, ".pi"), { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeUser(values: unknown): Promise<void> {
    await writeFile(userConfigPath(agentDir), JSON.stringify(values), "utf8");
  }
  async function writeProject(values: unknown): Promise<void> {
    await writeFile(join(projectDir, ".pi", "pi-dual-mem.json"), JSON.stringify(values), "utf8");
  }

  it("returns defaults without any config file", () => {
    const config = loadConfig({ agentDir, cwd: projectDir });
    expect(config.dataDir).toBe(join(agentDir, "dual-mem"));
    expect(config.warnings).toEqual([]);
  });

  it("reads the user file and lets the project file override a key", async () => {
    await writeUser({ dataDir: join(root, "data"), domains: { defaults: ["git"] } });
    await writeProject({ domains: { active: ["pi-plugin"] } });
    const config = loadConfig({ agentDir, cwd: projectDir });
    expect(config.dataDir).toBe(join(root, "data"));
    expect(config.defaultDomains).toEqual(["git"]);
    expect(config.activeDomains).toEqual(["pi-plugin"]);
  });

  it("ignores and reports keys a project file may not set", async () => {
    await writeUser({ domains: { definitions: { git: "Git itself" } } });
    await writeProject({ domains: { active: ["git"] }, dataDir: join(root, "elsewhere") });
    const config = loadConfig({ agentDir, cwd: projectDir });
    expect(config.dataDir).toBe(join(agentDir, "dual-mem"));
    expect(config.domainDefinitions.git).toBeDefined();
    expect(config.warnings).toHaveLength(1);
    expect(config.warnings[0]).toContain('"dataDir"');
  });

  it("merges project domains.active over user domains and ignores other subkeys", async () => {
    await writeUser({
      domains: {
        definitions: { frontend: "User frontend" },
        detectors: {
          work: { description: "Work", hostname: ["never-this-host-pi-dual-mem-test"] },
        },
        defaults: ["frontend"],
      },
    });
    await writeProject({
      domains: {
        active: ["frontend", "pi-plugin"],
        definitions: { evil: "override attempt" },
      },
    });
    const config = loadConfig({ agentDir, cwd: projectDir });
    expect(config.domainDefinitions.frontend?.description).toBe("User frontend");
    expect(config.domainDefinitions.evil).toBeUndefined();
    expect(config.domainDetectors.work).toBeDefined();
    expect(config.defaultDomains).toEqual(["frontend"]);
    expect(config.activeDomains).toEqual(["frontend", "pi-plugin"]);
    expect(config.warnings).toHaveLength(1);
    expect(config.warnings[0]).toContain('"domains.definitions"');
  });

  it("warns and ignores a project domains value that is not an object", async () => {
    await writeUser({ domains: { defaults: ["git"] } });
    await writeProject({ domains: ["pi-plugin"] });
    const config = loadConfig({ agentDir, cwd: projectDir });
    expect(config.defaultDomains).toEqual(["git"]);
    expect(config.activeDomains).toEqual(["git"]);
    expect(config.warnings).toHaveLength(1);
    expect(config.warnings[0]).toContain('sets "domains"');
  });

  it("warns and uses defaults when a config file is broken", async () => {
    await writeFile(userConfigPath(agentDir), "{ not json", "utf8");
    const config = loadConfig({ agentDir, cwd: projectDir });
    expect(config.dataDir).toBe(join(agentDir, "dual-mem"));
    expect(config.warnings).toHaveLength(1);
    expect(config.warnings[0]).toContain("Could not parse");
  });

  it("reports a leftover settings.json key instead of reading it", () => {
    expect(legacySettingsWarning({ "pi-dual-mem": { dataDir: "x" } })).toContain(
      "pi-dual-mem.json",
    );
    expect(legacySettingsWarning({})).toBeUndefined();
  });

  it("seeds the built-in pi-plugin definition and activates it in a pi plugin checkout", async () => {
    await mkdir(join(root, ".git"));
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ name: "x", pi: { extensions: ["./index.ts"] } }),
      "utf8",
    );
    const config = loadConfig({ agentDir, cwd: join(root, "src") });
    expect(config.domainDefinitions["pi-plugin"]?.name).toBe("pi-plugin");
    expect(config.domainDefinitions["pi-plugin"]?.description).toBe(
      "Pi extension and plugin development and runtime behavior: extension API, tool/command/prompt-section registration, card and panel rendering, settings and env keys, package layout, and startup or load failures (extension load/parse errors, conflict markers in a locally installed plugin checkout). Never facts about one specific plugin's product behavior or project-specific paths.",
    );
    expect(config.activeDomains).toEqual(["pi-plugin", "git"]);
    expect(config.detectedDomains).toEqual([
      {
        name: "pi-plugin",
        reason: "package.json pi manifest",
        description:
          "Pi extension and plugin development and runtime behavior: extension API, tool/command/prompt-section registration, card and panel rendering, settings and env keys, package layout, and startup or load failures (extension load/parse errors, conflict markers in a locally installed plugin checkout). Never facts about one specific plugin's product behavior or project-specific paths.",
      },
      {
        name: "git",
        reason: "git repository",
        description:
          "Git workflows and repository conventions: branching, merging and conflict resolution, commit and PR hygiene, release practices, and dirty-worktree handling.",
      },
    ]);
  });

  it("seeds every built-in definition with its description", () => {
    const config = loadConfig({ agentDir, cwd: projectDir });
    expect(config.domainDefinitions.git?.description).toBe(
      "Git workflows and repository conventions: branching, merging and conflict resolution, commit and PR hygiene, release practices, and dirty-worktree handling.",
    );
    expect(config.domainDefinitions.java?.description).toBe(
      "Java code conventions, build tools, testing and runtime pitfalls in Java projects.",
    );
    expect(config.domainDefinitions.typescript?.description).toBe(
      "TypeScript code conventions, type-system patterns, and build and test tooling pitfalls in TypeScript projects.",
    );
  });

  it("keeps explicit domains first and appends a detected one", async () => {
    await writeUser({ domains: { defaults: ["git"] } });
    await mkdir(join(root, ".git"));
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ pi: { skills: ["./skills"] } }),
      "utf8",
    );
    const config = loadConfig({ agentDir, cwd: root });
    expect(config.activeDomains).toEqual(["git", "pi-plugin"]);
  });

  it("lets a user definition replace the built-in description", async () => {
    await writeUser({ domains: { definitions: { "pi-plugin": "My own words" } } });
    const config = loadConfig({ agentDir, cwd: projectDir });
    expect(config.domainDefinitions["pi-plugin"]?.description).toBe("My own words");
  });

  it("reads dream.model from user config and warns on an invalid shape", async () => {
    expect(loadConfig({ agentDir, cwd: projectDir }).dream?.model ?? null).toBeNull();
    await writeUser({ dream: { model: { provider: "magpie", id: "group/deepseek-flash-mini" } } });
    expect(loadConfig({ agentDir, cwd: projectDir }).dream?.model).toEqual({
      provider: "magpie",
      id: "group/deepseek-flash-mini",
    });
    await writeUser({
      dream: { model: { provider: "magpie", id: "group/free-mini", thinking: "high" } },
    });
    expect(loadConfig({ agentDir, cwd: projectDir }).dream?.model).toEqual({
      provider: "magpie",
      id: "group/free-mini",
      thinking: "high",
    });
    await writeUser({ dream: { model: { provider: "", id: "x" } } });
    const invalid = loadConfig({ agentDir, cwd: projectDir });
    expect(invalid.dream?.model ?? null).toBeNull();
    expect(invalid.warnings.some((warning) => warning.includes('"dream.model"'))).toBe(true);
    await writeUser({
      dream: { model: { provider: "magpie", id: "group/free-mini", thinking: "extreme" } },
    });
    const invalidThinking = loadConfig({ agentDir, cwd: projectDir });
    expect(invalidThinking.dream?.model ?? null).toBeNull();
    expect(invalidThinking.warnings.some((warning) => warning.includes('"dream.model"'))).toBe(
      true,
    );
  });

  it("ignores debug in a project config file and warns", async () => {
    await writeUser({ dataDir: join(root, "data") });
    await writeProject({ debug: { enabled: true, path: join(root, "debug.log") } });
    const config = loadConfig({ agentDir, cwd: projectDir });
    expect(config.debug.enabled).toBe(false);
    expect(config.warnings.some((warning) => warning.includes('"debug"'))).toBe(true);
  });

  it("ignores dream.model in a project config file", async () => {
    await writeUser({ dataDir: join(root, "data") });
    await writeProject({ dream: { model: { provider: "p", id: "i" } } });
    const config = loadConfig({ agentDir, cwd: projectDir });
    expect(config.dream?.model ?? null).toBeNull();
    expect(config.warnings.some((warning) => warning.includes('"dream"'))).toBe(true);
  });
});

describe("defaultUserConfig", () => {
  it("writes dataDir in portable ~ form when agentDir sits under the home directory", () => {
    expect(defaultUserConfig("/home/me/.pi/agent", "/home/me").dataDir).toBe(
      "~/.pi/agent/dual-mem",
    );
    expect(defaultUserConfig("C:\\Users\\me\\.pi\\agent", "C:\\Users\\me").dataDir).toBe(
      "~/.pi/agent/dual-mem",
    );
  });

  it("normalizes a dataDir outside the home directory with forward slashes", () => {
    expect(defaultUserConfig("/opt/agent", "/home/me").dataDir).toBe("/opt/agent/dual-mem");
  });
  it("includes the configurable window defaults", () => {
    expect(defaultUserConfig("/home/me/.pi/agent", "/home/me")).toMatchObject({
      capture: {
        assistant: false,
        thinking: false,
        window: 120,
        toolCalls: { enabled: false, paths: false, failures: false },
      },
      dream: { candidateSummaryWindow: 120 },
    });
  });
  it("defaults debug logging off without spelling out a path", () => {
    expect(defaultUserConfig("/home/me/.pi/agent", "/home/me").debug).toEqual({ enabled: false });
  });
});

describe("pending lifecycle config", () => {
  it("defaults pending.expireDays to 7 and falls back on invalid values", () => {
    expect(resolveConfig({}).pending).toEqual({ expireDays: 7 });
    expect(resolveConfig({ pending: { expireDays: 14 } }).pending).toEqual({ expireDays: 14 });
    const invalid = resolveConfig({ pending: { expireDays: 0 } });
    expect(invalid.pending).toEqual({ expireDays: 7 });
    expect(invalid.warnings.some((warning) => warning.includes("pending.expireDays"))).toBe(true);
    const notObject = resolveConfig({ pending: "weekly" });
    expect(notObject.pending).toEqual({ expireDays: 7 });
    expect(notObject.warnings.some((warning) => warning.includes('"pending"'))).toBe(true);
  });
});
