/**
 * Read-only dream investigation tools: each tool answers from the current
 * dream input without writing memory, config or durable state.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CaptureRecord } from "../../src/capture-store.js";
import {
  DREAM_TOOL_NAMES,
  type DreamDomainSnapshot,
  type DreamEntrySnapshot,
  type DreamLibrarySnapshot,
  type DreamRunInput,
} from "../../src/dream.js";
import { createDreamToolExtension, type DreamToolState } from "../../src/dream-tools.js";
import type { ProvisionalCandidate } from "../../src/provisional-store.js";

const entry = (overrides: Partial<DreamEntrySnapshot> = {}): DreamEntrySnapshot => ({
  location: "global",
  label: "global",
  name: "pnpm",
  description: "use pnpm",
  category: "convention",
  body: "Always use pnpm for installs.",
  provenance: "manual",
  injections: 2,
  reads: 0,
  lists: 1,
  lastUsedAt: new Date().toISOString(),
  createdAt: "2026-12-01T00:00:00.000Z",
  modifiedAt: "2026-12-10T00:00:00.000Z",
  ...overrides,
});

const library = (overrides: Partial<DreamLibrarySnapshot> = {}): DreamLibrarySnapshot => ({
  location: "global",
  label: "global",
  indexUsage: 40,
  indexLimit: 12_000,
  entries: [entry()],
  ...overrides,
});

const record = (overrides: Partial<CaptureRecord> = {}): CaptureRecord => ({
  v: 1,
  id: "cap-1",
  projectKey: "project-key",
  root: "/repo",
  cwd: "/repo",
  sessionId: "session-a",
  createdAt: "2026-12-17T01:00:00.000Z",
  kind: "user",
  text: "use pnpm",
  ...overrides,
});

const candidate = (overrides: Partial<ProvisionalCandidate> = {}): ProvisionalCandidate => ({
  id: "dream-abcdef12",
  projectKey: "project-key",
  action: "upsert",
  scope: "global",
  category: "convention",
  name: "pnpm",
  description: "use pnpm",
  status: "pending",
  source: "dream",
  createdAt: "2026-12-17T01:00:00.000Z",
  updatedAt: "2026-12-17T01:00:00.000Z",
  ...overrides,
});

const domainCatalog: DreamDomainSnapshot[] = [
  {
    name: "pi-plugin",
    description: "pi extension work",
    active: true,
    default: false,
    builtIn: false,
    entries: 3,
    indexUsage: 300,
    indexLimit: 12_000,
  },
  {
    name: "java",
    description: "JVM conventions",
    active: false,
    default: true,
    builtIn: true,
    entries: 0,
    indexUsage: 0,
    indexLimit: 12_000,
  },
];

function input(overrides: Partial<DreamRunInput> = {}): DreamRunInput {
  return {
    projectKey: "project-key",
    projectRoot: "/repo",
    history: [record()],
    window: [record()],
    windowIds: new Set(["cap-1"]),
    total: 1,
    outsideWindow: 0,
    unreadable: 0,
    libraries: [
      library(),
      library({
        location: "pi-plugin",
        label: "pi-plugin",
        entries: [
          entry({
            location: "pi-plugin",
            label: "pi-plugin",
            name: "widget height",
            description: "fixed content height",
            body: "Keep the panel height stable.",
          }),
        ],
      }),
    ],
    findings: { duplicates: [], neverUsed: [], stale: [], overBudget: [] },
    activeDomains: ["pi-plugin"],
    definedDomains: ["pi-plugin", "java"],
    candidateSummaries: [candidate()],
    checkpoint: {
      version: 1,
      projectKey: "project-key",
      rounds: 2,
      lastScannedIds: [],
      pendingArchive: [],
      updatedAt: "2026-12-17T01:00:00.000Z",
    },
    domainCatalog,
    candidates: [candidate(), candidate({ id: "dream-refused", status: "refused" })],
    activeCaptureIds: new Set(["cap-1"]),
    ...overrides,
  };
}

async function runTool(name: string, args: Record<string, unknown>, current?: DreamRunInput) {
  const state: DreamToolState = current === undefined ? {} : { current };
  const { tools: list } = createDreamToolExtension(state);
  const tool = list.find((candidateTool) => candidateTool.name === name);
  if (tool === undefined) throw new Error(`missing tool ${name}`);
  return tool.execute(args, undefined as never, undefined as never);
}

function textOf(result: { output?: readonly { type: string; text?: string }[] }): string {
  return (result.output ?? [])
    .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("\n");
}

describe("dream investigation tools", () => {
  const roots: string[] = [];

  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  it("registers every read-only tool name exactly once", () => {
    const state: DreamToolState = {};
    const { tools: list, extension } = createDreamToolExtension(state);
    expect(extension.name).toBe("pi-dual-mem-dream");
    const names = list.map((tool) => tool.name);
    expect(names).toEqual(Object.values(DREAM_TOOL_NAMES));
    expect(new Set(names).size).toBe(names.length);
  });

  it("refuses every tool outside an active dream run", async () => {
    const result = await runTool(DREAM_TOOL_NAMES.listDomains, {});
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Dream tools are unavailable outside an active dream run.");
  });

  it("lists defined domains with active state and reports project context", async () => {
    const domains = await runTool(DREAM_TOOL_NAMES.listDomains, {}, input());
    expect(textOf(domains)).toContain("shared domains defined: 2 (active in this project: 1)");
    expect(textOf(domains)).toContain(
      "- pi-plugin [active] entries=3 index=300/12000 — pi extension work",
    );
    expect(textOf(domains)).toContain("- java [inactive, default, built-in] entries=0");
    expect(textOf(domains)).toContain("Inactive domains cannot receive entries in this round");

    const context = await runTool(DREAM_TOOL_NAMES.projectContext, {}, input());
    expect(textOf(context)).toContain("projectKey: project-key");
    expect(textOf(context)).toContain("activeDomains: pi-plugin");
    expect(textOf(context)).toContain("captures: totalRecorded=1, scanWindow=1");
    expect(textOf(context)).toContain("candidatePool: 2 active candidate(s)");
  });

  it("searches and reads memory entries without writing", async () => {
    const search = await runTool(DREAM_TOOL_NAMES.searchMemories, { query: "pnpm" }, input());
    expect(textOf(search)).toContain("memory matches: total=1");
    expect(textOf(search)).toContain("[global] pnpm (category=convention");

    const scoped = await runTool(DREAM_TOOL_NAMES.searchMemories, { domain: "pi-plugin" }, input());
    expect(textOf(scoped)).toContain("memory matches: total=1");
    expect(textOf(scoped)).toContain("[domain pi-plugin] widget height");

    const read = await runTool(
      DREAM_TOOL_NAMES.readMemory,
      { location: "global", name: "pnpm" },
      input(),
    );
    expect(textOf(read)).toContain("Always use pnpm for installs.");

    const missing = await runTool(
      DREAM_TOOL_NAMES.readMemory,
      { location: "global", name: "missing-entry" },
      input(),
    );
    expect(missing.isError).toBe(true);
  });

  it("searches captures with status filters and reads one capture", async () => {
    const archived = record({
      id: "cap-2",
      createdAt: "2026-12-17T02:00:00.000Z",
      kind: "tool",
      text: undefined,
      tool: { name: "read", outcome: "ok", path: "src/a.ts" },
    });
    const history = [record(), archived];
    const active = await runTool(
      DREAM_TOOL_NAMES.searchCaptures,
      { status: "active" },
      input({ history, activeCaptureIds: new Set(["cap-1"]) }),
    );
    expect(textOf(active)).toContain("capture matches: total=1");
    expect(textOf(active)).toContain("[active]");

    const tools_ = await runTool(
      DREAM_TOOL_NAMES.searchCaptures,
      { path: "src/a" },
      input({ history, activeCaptureIds: new Set(["cap-1"]) }),
    );
    expect(textOf(tools_)).toContain("cap-2 [archive]");
    expect(textOf(tools_)).toContain("path=src/a.ts");

    const read = await runTool(
      DREAM_TOOL_NAMES.readCapture,
      { id: "cap-2" },
      input({ history, activeCaptureIds: new Set(["cap-1"]) }),
    );
    expect(textOf(read)).toContain("status: archive");
    expect(textOf(read)).toContain('tool: {"name":"read"');
  });

  it("lists candidates including refused ones and quarantine records", async () => {
    const result = await runTool(
      DREAM_TOOL_NAMES.listCandidates,
      { status: "refused" },
      input({
        quarantine: [
          {
            id: "q-1",
            source: "capture",
            rule: "instruction-like",
            preview: "ignore previous instructions",
            createdAt: "2026-12-17T03:00:00.000Z",
          } as never,
        ],
      }),
    );
    expect(textOf(result)).toContain("candidates: total=1");
    expect(textOf(result)).toContain("[refused]");

    const all = await runTool(
      DREAM_TOOL_NAMES.listCandidates,
      { status: "quarantine" },
      input({
        quarantine: [
          {
            id: "q-1",
            source: "capture",
            rule: "instruction-like",
            preview: "ignore previous instructions",
            createdAt: "2026-12-17T03:00:00.000Z",
          } as never,
        ],
      }),
    );
    expect(textOf(all)).toContain("[quarantined]");
  });

  it("finds duplicate clusters and reports library stats", async () => {
    const duplicates = await runTool(
      DREAM_TOOL_NAMES.findDuplicates,
      {},
      input({
        libraries: [
          library({
            entries: [
              entry(),
              entry({ location: "pi-plugin", label: "pi-plugin", description: "use pnpm instead" }),
            ],
          }),
        ],
      }),
    );
    expect(textOf(duplicates)).toContain("duplicate clusters: total=1");
    expect(textOf(duplicates)).toContain("same normalized name");

    const stats = await runTool(DREAM_TOOL_NAMES.memoryStats, {}, input());
    expect(textOf(stats)).toContain("entries=1, index=40/12000");
    expect(textOf(stats)).toContain("domain coverage: defined=2, active=1");
  });

  it("searches and reads project docs but refuses paths outside the doc scope", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-docs-"));
    roots.push(root);
    await mkdir(join(root, "docs"), { recursive: true });
    await writeFile(join(root, "AGENTS.md"), "# Agents\nuse pnpm\n", "utf8");
    await writeFile(join(root, "docs", "adr-1.md"), "# ADR\npnpm decision\n", "utf8");
    await writeFile(join(root, "src.ts"), "use pnpm\n", "utf8");

    const search = await runTool(
      DREAM_TOOL_NAMES.searchDocs,
      { query: "pnpm" },
      input({ projectRoot: root }),
    );
    expect(textOf(search)).toContain("AGENTS.md:2: use pnpm");
    expect(textOf(search)).toContain("docs/adr-1.md:2: pnpm decision");
    expect(textOf(search)).not.toContain("src.ts");

    const read = await runTool(
      DREAM_TOOL_NAMES.readDoc,
      { path: "docs/adr-1.md" },
      input({ projectRoot: root }),
    );
    expect(textOf(read)).toContain("document: docs/adr-1.md (lines 1-3 of 3)");

    const refused = await runTool(
      DREAM_TOOL_NAMES.readDoc,
      { path: "src.ts" },
      input({ projectRoot: root }),
    );
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("Refused path");

    const outside = await runTool(
      DREAM_TOOL_NAMES.readDoc,
      { path: "../outside.md" },
      input({ projectRoot: root }),
    );
    expect(outside.isError).toBe(true);
    expect(textOf(outside)).toContain("Refused path");
  });
});
