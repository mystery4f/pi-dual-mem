import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveConfig } from "../../src/config.js";
import { analyzeUserPrompt, findReplaceableEntries } from "../../src/curate.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

describe("heuristic memory curation matcher", () => {
  it("proposes a self-domain candidate for a Chinese cue sentence", () => {
    const proposal = analyzeUserPrompt({
      prompt: "以后都别用 pnpm",
      activeDomains: [],
      definedDomains: [],
    });
    expect(proposal).toMatchObject({
      scope: "domain",
      category: "convention",
      name: "以后都别用 pnpm",
      content: "以后都别用 pnpm",
      evidence: "以后都别用 pnpm",
    });
    expect(proposal?.domain).toBeUndefined();
  });

  it("normalizes width and case before matching English cues", () => {
    const proposal = analyzeUserPrompt({
      prompt: "ＲＥＭＥＭＢＥＲ to use pnpm",
      activeDomains: [],
      definedDomains: [],
    });
    expect(proposal).toBeDefined();
    expect(proposal?.evidence).toBe("ＲＥＭＥＭＢＥＲ to use pnpm");
  });

  it("ignores cues inside paths, code, quotes, and blockquotes", () => {
    for (const prompt of [
      "update /tmp/always/never/file",
      "看看这个\n```\nremember always use pnpm\n```",
      "看看 `remember always use pnpm`",
      '用户说 "remember always use pnpm"',
      "用户说「记住以后都别用 pnpm」",
      "> remember always use pnpm",
    ]) {
      expect(analyzeUserPrompt({ prompt, activeDomains: [], definedDomains: [] })).toBeUndefined();
    }
  });

  it("skips questions and task-scoped sentences", () => {
    for (const prompt of [
      "记住以后都别用 pnpm？",
      "Should I remember always use pnpm?",
      "这次先记住别用 pnpm",
      "this time remember not to use pnpm",
    ]) {
      expect(analyzeUserPrompt({ prompt, activeDomains: [], definedDomains: [] })).toBeUndefined();
    }
  });

  it("routes explicit cross-project markers to the global library", () => {
    const proposal = analyzeUserPrompt({
      prompt: "记住，所有项目都别用 pnpm",
      activeDomains: [],
      definedDomains: [],
    });
    expect(proposal?.scope).toBe("global");
    expect(proposal?.domain).toBeUndefined();
  });

  it("routes to a named active shared domain and rejects inactive or unknown names", () => {
    const active = analyzeUserPrompt({
      prompt: "记住，以后都别用 pnpm，记进 frontend",
      activeDomains: ["frontend"],
      definedDomains: ["frontend", "backend"],
    });
    expect(active?.scope).toBe("domain");
    expect(active?.domain).toBe("frontend");

    for (const prompt of [
      "记住，以后都别用 pnpm，记进 backend",
      "记住，以后都别用 pnpm，记进 unknown-domain",
    ]) {
      expect(
        analyzeUserPrompt({
          prompt,
          activeDomains: ["frontend"],
          definedDomains: ["frontend", "backend"],
        }),
      ).toBeUndefined();
    }
  });

  it("rejects sentences with secret-like strings", () => {
    for (const prompt of [
      "记住以后用 sk-abcdefghijklmnopqrstuvwxyz123456",
      "remember password=supersecret123",
      "记住这个令牌 abcdefghijklmnopqrstuvwxyz1234567890AB",
    ]) {
      expect(analyzeUserPrompt({ prompt, activeDomains: [], definedDomains: [] })).toBeUndefined();
    }
  });

  it("finds replaceable entries with normalized substring matching", () => {
    const matches = findReplaceableEntries(
      [
        { name: "pnpm", description: undefined, body: "以后都别用 pnpm" },
        { name: "vitest", description: "test runner", body: "use vitest" },
      ],
      {
        scope: "domain",
        category: "convention",
        name: "以后都别用 pnpm",
        description: "以后都别用 pnpm",
        content: "以后都别用 pnpm",
        evidence: "以后都别用 pnpm",
      },
    );
    expect(matches.map((entry) => entry.name)).toEqual(["pnpm"]);
  });
});

describe("curate config", () => {
  it("uses defaults when keys are missing", () => {
    const config = resolveConfig({});
    expect(config.curate).toEqual({ heuristics: true, maxPending: 5, model: null });
  });

  it("reads valid curate keys", () => {
    const config = resolveConfig({
      "curate.heuristics": false,
      "curate.maxPending": 3,
      "curate.model": { provider: "anthropic", id: "claude-haiku" },
    });
    expect(config.curate).toEqual({
      heuristics: false,
      maxPending: 3,
      model: { provider: "anthropic", id: "claude-haiku" },
    });
  });

  it("accepts null curate.model and warns on invalid values", () => {
    expect(resolveConfig({ "curate.model": null }).curate?.model).toBeNull();
    for (const bad of [
      { provider: "", id: "model" },
      { provider: "openai", id: 5 },
      { provider: "openai" },
      { provider: "openai", id: "model", extra: true },
      "openai/model",
    ]) {
      const config = resolveConfig({ "curate.model": bad });
      expect(config.curate?.model).toBeNull();
      expect(config.warnings.some((warning) => warning.includes("curate.model"))).toBe(true);
    }
  });

  it("warns and falls back to defaults for invalid curate keys", () => {
    const config = resolveConfig({
      "curate.heuristics": "yes",
      "curate.maxPending": 0,
      "curate.model": { provider: "", id: "" },
    });
    expect(config.curate).toEqual({ heuristics: true, maxPending: 5, model: null });
    expect(config.warnings.some((warning) => warning.includes("curate.heuristics"))).toBe(true);
    expect(config.warnings.some((warning) => warning.includes("curate.maxPending"))).toBe(true);
    expect(config.warnings.some((warning) => warning.includes("curate.model"))).toBe(true);
  });

  it("ignores curate keys in a project config file", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-curate-config-"));
    roots.push(root);
    const project = join(root, ".pi");
    await import("node:fs/promises").then(({ mkdir }) => mkdir(project, { recursive: true }));
    await writeFile(join(project, "pi-dual-mem.json"), JSON.stringify({ "curate.maxPending": 2 }));
    const { loadConfig } = await import("../../src/config.js");
    const config = loadConfig({ cwd: root });
    expect(config.curate?.maxPending).toBe(5);
    expect(config.warnings.some((warning) => warning.includes("curate.maxPending"))).toBe(true);
  });
});
