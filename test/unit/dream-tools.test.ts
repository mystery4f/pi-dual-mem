/**
 * Read-only dream investigation tools: each tool answers from the current
 * dream input without writing memory, config or durable state.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Tool, ToolCall } from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import { afterEach, describe, expect, it } from "vitest";
import type {
  BundleOperation,
  BundleProposalInput,
  ProposalBundle,
} from "../../src/bundle-store.js";
import type { CaptureRecord } from "../../src/capture-store.js";
import { compactOperationRow } from "../../src/dream/investigation.js";
import {
  DREAM_LIGHT_TOOL_NAMES_LIST,
  DREAM_TOOL_DEFINITIONS,
} from "../../src/dream/tool-catalog.js";
import {
  computeDreamToolResultBudget,
  DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS,
  type DreamToolState,
  getFinishedDreamResult,
  MAX_DREAM_TOOL_RESULT_BUDGET_CHARS,
  MIN_DREAM_TOOL_RESULT_BUDGET_CHARS,
} from "../../src/dream/tool-state.js";
import {
  DREAM_PROPOSAL_TOOL_NAMES,
  DREAM_PROPOSAL_TOOL_NAMES_LIST,
  DREAM_TOOL_NAMES,
  DREAM_TOOL_NAMES_LIST,
  type DreamDomainSnapshot,
  type DreamEntrySnapshot,
  type DreamLibrarySnapshot,
} from "../../src/dream-prompt.js";
import type { DreamProposalService } from "../../src/dream-proposals.js";
import { createDreamToolExtension } from "../../src/dream-tools.js";
import type { DreamRunInput } from "../../src/dream-validation.js";
import type { ProvisionalCandidate } from "../../src/provisional-store.js";
import { type ReviewItem, reviewOperationFromBundle } from "../../src/review-store.js";
import { probeSymlinkCapability } from "../support/symlink-capability.js";

// Skip when the OS refuses symlink creation; probeSymlinkCapability().reason names the cause.
const symlinksUnsupported = !probeSymlinkCapability().supported;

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

const proposalBundle = (overrides: Partial<ProposalBundle> = {}): ProposalBundle => ({
  version: 1,
  id: "bundle-pending-1",
  projectKey: "project-key",
  summary: "Runtime preferences",
  operations: [
    {
      action: "delete",
      scope: "global",
      name: "pnpm",
      baseline: "present",
    },
  ],
  status: "pending",
  source: "dream",
  createdAt: "2026-12-17T05:00:00.000Z",
  updatedAt: "2026-12-17T05:00:00.000Z",
  ...overrides,
});

const normalizedPnpmUpsert: ProposalBundle["operations"][number] = {
  action: "upsert",
  scope: "global",
  category: "convention",
  name: "pnpm",
  description: "use pnpm",
  content: "Always use pnpm for installs.",
  baseline: "test-baseline",
};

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
    findings: { duplicates: [], nearDuplicates: [], neverUsed: [], stale: [], overBudget: [] },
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

function toolRunner(state: DreamToolState, options?: { readonly mode?: "full" | "light" }) {
  const { tools: list } = createDreamToolExtension(state, options);
  return (name: string, args: Record<string, unknown>) => {
    const tool = list.find((candidateTool) => candidateTool.name === name);
    if (tool === undefined) throw new Error(`missing tool ${name}`);
    return tool.execute(args, undefined as never, undefined as never);
  };
}

async function runTool(name: string, args: Record<string, unknown>, current?: DreamRunInput) {
  const state: DreamToolState = current === undefined ? {} : { current };
  return toolRunner(state)(name, args);
}

function textOf(result: { output?: readonly { type: string; text?: string }[] }): string {
  return (result.output ?? [])
    .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("\n");
}

function fakeProposalService() {
  const validated: BundleProposalInput[] = [];
  const created: BundleProposalInput[] = [];
  let failWith: { code: "E_CONFLICT"; message: string } | undefined;
  let failWithdraw: { code: "E_STALE"; message: string } | undefined;
  const withdrawn: { id: string; reason?: string }[] = [];
  const normalize = (input: BundleProposalInput): BundleOperation[] =>
    input.operations.map(
      (operation) => ({ ...operation, baseline: "test-baseline" }) as BundleOperation,
    );
  const service: DreamProposalService = {
    async validate(input) {
      validated.push(input);
      if (failWith !== undefined) return { ok: false, ...failWith };
      return { ok: true, value: { operations: normalize(input) } };
    },
    async create(input) {
      created.push(input);
      const bundle: ProposalBundle = {
        version: 1,
        id: `bundle-${created.length}`,
        projectKey: "project-key",
        summary: input.summary,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        operations: normalize(input),
        status: "pending",
        source: "dream",
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z",
      };
      return { ok: true, value: bundle };
    },
    async withdraw(id, options) {
      withdrawn.push({
        id,
        ...(options?.reason === undefined ? {} : { reason: options.reason }),
      });
      if (failWithdraw !== undefined) return { ok: false, ...failWithdraw };
      const item: ReviewItem = {
        schema: 2,
        id,
        projectKey: "project-key",
        kind: "bundle",
        revision: "withdrawn",
        signature: "test-signature",
        title: "Withdrawn bundle",
        summary: "Withdrawn bundle",
        source: { kind: "dream" },
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z",
        operations: [
          reviewOperationFromBundle({
            action: "delete",
            scope: "global",
            name: "pnpm",
            baseline: "absent",
          }),
        ],
        status: "withdrawn",
        decision: {
          outcome: "withdrawn",
          at: "2026-12-17T00:00:00.000Z",
          by: "dream",
        },
      };
      return { ok: true, value: item };
    },
  };
  return {
    service,
    validated,
    created,
    withdrawn,
    failNext(message: string) {
      failWith = { code: "E_CONFLICT", message };
    },
    clearFailure() {
      failWith = undefined;
    },
    failWithdraw(message: string) {
      failWithdraw = { code: "E_STALE", message };
    },
    clearWithdrawFailure() {
      failWithdraw = undefined;
    },
  };
}

describe("dream investigation tools", () => {
  const roots: string[] = [];

  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  it("registers every dream tool name exactly once including proposal tools", () => {
    const state: DreamToolState = {};
    const { tools: list, extension } = createDreamToolExtension(state);
    expect(extension.name).toBe("pi-dual-mem-dream");
    const names = list.map((tool) => tool.name);
    expect(names).toEqual([...DREAM_TOOL_NAMES_LIST, ...DREAM_PROPOSAL_TOOL_NAMES_LIST]);
    expect(names).toHaveLength(22);
    expect(new Set(names).size).toBe(names.length);
  });

  it("keeps dream tool descriptions plus parameter schemas within 8,000 characters", () => {
    const state: DreamToolState = {};
    const { tools: list } = createDreamToolExtension(state);
    const total = list.reduce(
      (sum, tool) => sum + tool.description.length + JSON.stringify(tool.parameters).length,
      0,
    );
    expect(total).toBeLessThanOrEqual(8_000);
  });

  it("drops full-only curation tools from the light catalog and keeps it within 8,000 characters", () => {
    const { tools: list } = createDreamToolExtension({}, { mode: "light" });
    expect(list.map((tool) => tool.name)).toEqual([...DREAM_LIGHT_TOOL_NAMES_LIST]);
    expect(list.map((tool) => tool.name)).not.toContain("dream_propose_delete");
    expect(list.map((tool) => tool.name)).not.toContain("dream_find_duplicates");
    expect(list.map((tool) => tool.name)).not.toContain("dream_memory_stats");
    expect(list.map((tool) => tool.name)).toContain("dream_propose_upsert");
    expect(list.map((tool) => tool.name)).not.toContain("dream_withdraw_proposal");
    expect(list.map((tool) => tool.name)).toContain("dream_drop_proposal_operation");
    const total = list.reduce(
      (sum, tool) => sum + tool.description.length + JSON.stringify(tool.parameters).length,
      0,
    );
    expect(total).toBeLessThanOrEqual(8_000);
  });

  it("restricts light capture search to the scan window and hides history in schema and runtime", async () => {
    const { tools } = createDreamToolExtension({}, { mode: "light" });
    const search = tools.find((tool) => tool.name === "dream_search_captures");
    expect(search).toBeDefined();
    if (search === undefined) return;
    expect(search.description).not.toContain("history");
    expect(JSON.stringify(search.parameters)).not.toContain("history");
    const historyCall: ToolCall = {
      type: "toolCall",
      id: "call-history",
      name: search.name,
      arguments: { scope: "history" },
    };
    expect(() => validateToolArguments(search as Tool, historyCall)).toThrow();
    const lightState: DreamToolState = {
      current: input({ mode: "light", history: [record(), record({ id: "cap-old" })] }),
    };
    const runLight = toolRunner(lightState, { mode: "light" });
    const refused = await runLight("dream_search_captures", { scope: "history" });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("scope=history is unavailable in light session-end mode");
    const windowed = await runLight("dream_search_captures", { scope: "window" });
    expect(windowed.isError).toBeUndefined();
    const guide = await runLight(DREAM_TOOL_NAMES.readGuide, { topic: "profile-document" });
    expect(textOf(guide)).toContain("scope=window");
    expect(textOf(guide)).not.toContain("scope=history");
    expect(textOf(guide)).not.toContain("dream_propose_delete");
  });
  it("rejects out-of-window capture reads in light mode and keeps full-mode history reads", async () => {
    const { tools } = createDreamToolExtension({}, { mode: "light" });
    const readCaptureTool = tools.find((tool) => tool.name === DREAM_TOOL_NAMES.readCapture);
    expect(readCaptureTool?.description).toContain("refused in light session-end mode");
    const history = [record(), record({ id: "cap-old", text: "old capture text" })];
    const lightState: DreamToolState = { current: input({ mode: "light", history }) };
    const lightRead = toolRunner(lightState, { mode: "light" });
    const refused = await lightRead(DREAM_TOOL_NAMES.readCapture, { id: "cap-old" });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain(
      `Capture id "cap-old" is outside this round's frozen scan window`,
    );
    const inside = await lightRead(DREAM_TOOL_NAMES.readCapture, { id: "cap-1" });
    expect(inside.isError).toBeUndefined();
    expect(textOf(inside)).toContain("text: use pnpm");

    const fullState: DreamToolState = { current: input({ mode: "full", history }) };
    const fullRead = toolRunner(fullState, { mode: "full" });
    const old = await fullRead(DREAM_TOOL_NAMES.readCapture, { id: "cap-old" });
    expect(old.isError).toBeUndefined();
    expect(textOf(old)).toContain("text: old capture text");
  });
  it("refuses every tool outside an active dream run", async () => {
    for (const name of [...DREAM_TOOL_NAMES_LIST, ...DREAM_PROPOSAL_TOOL_NAMES_LIST]) {
      const result = await runTool(name, {});
      expect(result.isError, name).toBe(true);
      expect(textOf(result), name).toContain(
        "Dream tools are unavailable outside an active dream run.",
      );
    }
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

  it("batches memory search queries with labelled sections", async () => {
    const current = input();
    const single = await runTool(DREAM_TOOL_NAMES.searchMemories, { query: "pnpm" }, current);
    const singleViaBatch = await runTool(
      DREAM_TOOL_NAMES.searchMemories,
      { queries: ["pnpm"] },
      current,
    );
    expect(textOf(singleViaBatch)).toBe(textOf(single));
    expect(textOf(single)).not.toContain('query "pnpm":');

    const batch = await runTool(
      DREAM_TOOL_NAMES.searchMemories,
      { queries: ["pnpm", "widget"] },
      current,
    );
    const text = textOf(batch);
    expect(text).toContain('query "pnpm":\nmemory matches: total=1');
    expect(text).toContain("[global] pnpm");
    expect(text).toContain('query "widget":\nmemory matches: total=1');
    expect(text).toContain("[domain pi-plugin] widget height");
  });

  it("batches doc search queries with labelled sections and rejects empty input", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-docs-batch-"));
    roots.push(root);
    await mkdir(join(root, "docs"), { recursive: true });
    await writeFile(join(root, "AGENTS.md"), "# Agents\nuse pnpm\n", "utf8");
    await writeFile(join(root, "docs", "adr-1.md"), "# ADR\npnpm decision\n", "utf8");

    const single = await runTool(
      DREAM_TOOL_NAMES.searchDocs,
      { query: "pnpm" },
      input({ projectRoot: root }),
    );
    const singleViaBatch = await runTool(
      DREAM_TOOL_NAMES.searchDocs,
      { queries: ["pnpm"] },
      input({ projectRoot: root }),
    );
    expect(textOf(singleViaBatch)).toBe(textOf(single));
    expect(textOf(single)).not.toContain('query "pnpm":');

    const batch = await runTool(
      DREAM_TOOL_NAMES.searchDocs,
      { queries: ["pnpm", "ADR"] },
      input({ projectRoot: root }),
    );
    const text = textOf(batch);
    expect(text).toContain('query "pnpm":\ndoc matches: total=2');
    expect(text).toContain("AGENTS.md:2: use pnpm");
    expect(text).toContain("docs/adr-1.md:2: pnpm decision");
    expect(text).toContain('query "ADR":\ndoc matches: total=1');
    expect(text).toContain("docs/adr-1.md:1: # ADR");

    const missing = await runTool(DREAM_TOOL_NAMES.searchDocs, {}, input({ projectRoot: root }));
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain(
      "dream_search_docs requires a non-empty query or at least one non-empty queries entry.",
    );
  });

  it("deduplicates repeated search queries and lets queries win over query", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-docs-dedupe-"));
    roots.push(root);
    await mkdir(join(root, "docs"), { recursive: true });
    await writeFile(join(root, "AGENTS.md"), "# Agents\nuse pnpm\n", "utf8");
    await writeFile(join(root, "docs", "adr-1.md"), "# ADR\npnpm decision\n", "utf8");
    const current = input({ projectRoot: root });

    const docsSingle = await runTool(DREAM_TOOL_NAMES.searchDocs, { query: "pnpm" }, current);
    const docsDuplicates = await runTool(
      DREAM_TOOL_NAMES.searchDocs,
      { queries: ["pnpm", " pnpm ", "PNPM"] },
      current,
    );
    expect(textOf(docsDuplicates)).toBe(textOf(docsSingle));
    const docsBoth = await runTool(
      DREAM_TOOL_NAMES.searchDocs,
      { query: "ADR", queries: ["pnpm"] },
      current,
    );
    expect(textOf(docsBoth)).toBe(textOf(docsSingle));

    const memSingle = await runTool(DREAM_TOOL_NAMES.searchMemories, { query: "pnpm" }, current);
    const memDuplicates = await runTool(
      DREAM_TOOL_NAMES.searchMemories,
      { queries: ["pnpm", "PNPM"] },
      current,
    );
    expect(textOf(memDuplicates)).toBe(textOf(memSingle));
    const memBatch = await runTool(
      DREAM_TOOL_NAMES.searchMemories,
      { queries: ["pnpm", "pnpm", "widget"] },
      current,
    );
    expect(textOf(memBatch)).toContain('query "pnpm":');
    expect(textOf(memBatch)).toContain('query "widget":');
    expect(textOf(memBatch)).not.toContain('query "PNPM":');
    const memBoth = await runTool(
      DREAM_TOOL_NAMES.searchMemories,
      { query: "widget", queries: ["pnpm"] },
      current,
    );
    expect(textOf(memBoth)).toBe(textOf(memSingle));
    const memFallback = await runTool(
      DREAM_TOOL_NAMES.searchMemories,
      { query: "pnpm", queries: ["", "   "] },
      current,
    );
    expect(textOf(memFallback)).toBe(textOf(memSingle));
  });

  it("searches, reads and proposes profile entries", async () => {
    const profileLibrary = library({
      location: "profile",
      label: "profile",
      entries: [
        entry({
          location: "profile",
          label: "profile",
          name: "concise replies",
          description: "prefer short answers",
          body: "Prefers concise replies.",
        }),
      ],
    });
    const current = input({ libraries: [...input().libraries, profileLibrary] });
    const search = await runTool(DREAM_TOOL_NAMES.searchMemories, { query: "concise" }, current);
    expect(textOf(search)).toContain("[profile] concise replies");
    const read = await runTool(
      DREAM_TOOL_NAMES.readMemory,
      { location: "profile", name: "concise replies" },
      current,
    );
    expect(textOf(read)).toContain("Prefers concise replies.");

    const fake = fakeProposalService();
    const state: DreamToolState = { current, proposals: fake.service };
    const run = toolRunner(state);
    const staged = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
      scope: "profile",
      category: "preference",
      name: "concise replies",
      description: "prefer short answers",
      content: "Prefers concise replies.",
      bundle: "profile",
      summary: "Update profile preference",
    });
    expect(staged.isError).toBeUndefined();
    const validated = await run(DREAM_PROPOSAL_TOOL_NAMES.validateProposal, {});
    expect(textOf(validated)).toContain("#1 upsert profile:concise replies [preference]");
    const finished = await run(DREAM_PROPOSAL_TOOL_NAMES.finishDream, {
      report: "Profile preference proposed.",
    });
    expect(finished.isError).toBeUndefined();
    expect(fake.created[0]?.operations).toMatchObject([
      { action: "upsert", scope: "profile", name: "concise replies" },
    ]);

    const withDomainFake = fakeProposalService();
    const badRun = toolRunner({ current, proposals: withDomainFake.service });
    const badStaged = await badRun(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
      scope: "profile",
      domain: "self",
      category: "preference",
      name: "bad",
      description: "bad",
      content: "bad",
      bundle: "bad",
      summary: "Bad profile proposal",
    });
    expect(badStaged.isError).toBe(true);
    expect(textOf(badStaged)).toContain('scope "profile" must not set domain');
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
    expect(textOf(active)).toContain("capture matches: scope=window");
    expect(textOf(active)).toContain("total=1");
    expect(textOf(active)).toContain("[active]");

    const tools_ = await runTool(
      DREAM_TOOL_NAMES.searchCaptures,
      { path: "src/a", scope: "history" },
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

  it("lists pending and refused proposal bundles with signatures in the candidate pool", async () => {
    const inputValue = input({
      proposalBundles: [
        proposalBundle(),
        proposalBundle({ id: "bundle-refused-1", status: "refused", summary: "Refused bundle" }),
      ],
    });
    const listed = await runTool(
      DREAM_TOOL_NAMES.listCandidates,
      { status: "pending" },
      inputValue,
    );
    expect(textOf(listed)).toContain("candidates: total=2");
    expect(textOf(listed)).toContain("bundle-pending-1 [pending bundle] signature=");
    expect(textOf(listed)).toContain('summary="Runtime preferences"');
    expect(textOf(listed)).toContain("operations=1");
    expect(textOf(listed)).toContain("  - action=delete target=global:pnpm");
    expect(textOf(listed)).not.toContain("bundle-refused-1");

    const upsertRow = compactOperationRow({
      action: "upsert",
      scope: "domain",
      domain: "pi-plugin",
      category: "convention",
      name: "use-pnpm",
      description: "Use pnpm for installs",
      content: "body",
      baseline: "absent",
    });
    expect(upsertRow).toContain(
      "action=upsert target=domain pi-plugin:use-pnpm category=convention",
    );
    expect(upsertRow).toContain('name="use-pnpm" description="Use pnpm for installs"');
    const domainRow = compactOperationRow({
      action: "create_domain",
      name: "typescript",
      description: "TypeScript conventions with a deliberately long description that keeps going",
      baseline: "absent",
    });
    expect(domainRow).toContain("action=create_domain target=typescript");
    expect(domainRow.length).toBeLessThanOrEqual(200);

    const refused = await runTool(
      DREAM_TOOL_NAMES.listCandidates,
      { status: "refused" },
      inputValue,
    );
    expect(textOf(refused)).toContain("bundle-refused-1 [refused bundle] signature=");
    expect(textOf(refused)).not.toContain("bundle-pending-1");

    const context = await runTool(DREAM_TOOL_NAMES.projectContext, {}, inputValue);
    expect(textOf(context)).toContain("2 proposal bundle(s)");
  });

  it("lists sanitized recent user rejections and policy refusals in the candidate pool", async () => {
    const recentRejections = [
      {
        id: "review-user-1",
        kind: "single" as const,
        signature: "sig-user",
        outcome: "rejected" as const,
        actor: "user" as const,
        action: "upsert",
        target: "global:rule-1",
        domain: "global",
        operations: [{ action: "upsert", target: "global:rule-1", domain: "global" }],
        code: "duplicate" as const,
        note: "already covered",
        at: "2026-12-17T05:00:00.000Z",
      },
      {
        id: "review-policy-1",
        kind: "bundle" as const,
        signature: "sig-policy",
        outcome: "refused" as const,
        actor: "policy" as const,
        action: "upsert",
        target: "global:rule-2",
        domain: "global",
        operations: [{ action: "upsert", target: "global:rule-2", domain: "global" }],
        code: "unsafe" as const,
        at: "2026-12-17T04:00:00.000Z",
      },
    ];
    const inputValue = input({ recentRejections });
    const all = await runTool(DREAM_TOOL_NAMES.listCandidates, {}, inputValue);
    const allText = textOf(all);
    expect(allText).toContain("review-user-1 [rejected by user]");
    expect(allText).toContain("signature=sig-user");
    expect(allText).toContain("code=duplicate");
    expect(allText).toContain('note="already covered"');
    expect(allText).toContain("review-policy-1 [refused by policy]");
    expect(allText).toContain("signature=sig-policy");
    expect(allText).toContain("code=unsafe");

    const rejectedOnly = await runTool(
      DREAM_TOOL_NAMES.listCandidates,
      { status: "rejected" },
      inputValue,
    );
    expect(textOf(rejectedOnly)).toContain("review-user-1");
    expect(textOf(rejectedOnly)).not.toContain("review-policy-1");

    const refusedOnly = await runTool(
      DREAM_TOOL_NAMES.listCandidates,
      { status: "refused" },
      inputValue,
    );
    expect(textOf(refusedOnly)).toContain("review-policy-1");
    expect(textOf(refusedOnly)).not.toContain("review-user-1");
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

    const similar = await runTool(
      DREAM_TOOL_NAMES.findDuplicates,
      {},
      input({
        libraries: [
          library({
            entries: [
              entry({
                name: "视频合成滤镜图",
                description: "合成视频",
                body: "视频合成统一走 ffmpeg filter_complex 滤镜图，不要做中间文件拼接，防止重复编码。",
              }),
              entry({
                name: "ffmpeg 合成",
                description: "合成视频",
                body: "视频合成统一走 ffmpeg filter_complex 滤镜图，不要做中间文件拼接，防止重复编码。",
              }),
            ],
          }),
        ],
      }),
    );
    expect(textOf(similar)).toContain("duplicate clusters: total=1");
    expect(textOf(similar)).toContain("token overlap");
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
  it("lists dream guides and returns guide topics on demand", async () => {
    const listed = await runTool(DREAM_TOOL_NAMES.readGuide, {}, input());
    expect(listed.isError).toBeUndefined();
    expect(textOf(listed)).toContain("profile-document");
    expect(textOf(listed)).toContain("work-mode-feedback");

    const profile = await runTool(
      DREAM_TOOL_NAMES.readGuide,
      { topic: "profile-document" },
      input(),
    );
    expect(profile.isError).toBeUndefined();
    expect(textOf(profile)).toContain("# Profile document guide");

    const feedback = await runTool(
      DREAM_TOOL_NAMES.readGuide,
      { topic: "work-mode-feedback" },
      input(),
    );
    expect(feedback.isError).toBeUndefined();
    expect(textOf(feedback)).toContain("# Work-mode feedback guide");

    const unknown = await runTool(DREAM_TOOL_NAMES.readGuide, { topic: "nope" }, input());
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain('unknown dream guide topic "nope"');
  });

  it("accepts an unknown guide topic in the tool schema so the handler returns available topics", async () => {
    const descriptor = DREAM_TOOL_DEFINITIONS.find(
      (entry) => entry.name === DREAM_TOOL_NAMES.readGuide,
    );
    if (descriptor === undefined) throw new Error("dream_read_guide descriptor missing");
    const tool = {
      name: descriptor.name,
      description: descriptor.description,
      parameters: descriptor.parameters,
    } as Tool;
    const call: ToolCall = {
      type: "toolCall",
      id: "call-1",
      name: descriptor.name,
      arguments: { topic: "nope" },
    };
    const validated = validateToolArguments(tool, call);
    expect(validated).toEqual({ topic: "nope" });
    const unknown = await runTool(DREAM_TOOL_NAMES.readGuide, validated, input());
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain('unknown dream guide topic "nope"');
    expect(textOf(unknown)).toContain("profile-document");
    expect(textOf(unknown)).toContain("work-mode-feedback");
  });

  it("reports the last dream outcome in project context and refuses inactive domain reads", async () => {
    const context = await runTool(
      DREAM_TOOL_NAMES.projectContext,
      {},
      input({
        lastDream: {
          outcome: "failed",
          finishedAt: "2026-12-17T04:00:00.000Z",
          model: "fake/m",
          error: "turn_limit",
        },
      }),
    );
    expect(textOf(context)).toContain(
      "lastDream: failed · at 2026-12-17T04:00:00.000Z · model=fake/m · error=turn_limit",
    );

    const search = await runTool(DREAM_TOOL_NAMES.searchMemories, { domain: "java" }, input());
    expect(search.isError).toBe(true);
    expect(textOf(search)).toContain('No accessible library for domain "java"');

    const read = await runTool(
      DREAM_TOOL_NAMES.readMemory,
      { location: "java", name: "jvm-version" },
      input(),
    );
    expect(read.isError).toBe(true);
    expect(textOf(read)).toContain('Location "java" is not an accessible library');
  });

  it.skipIf(symlinksUnsupported)(
    "refuses an escaping symlinked docs root and a nested symlink escape",
    async () => {
      const outside = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-outside-"));
      roots.push(outside);
      await writeFile(join(outside, "leak.md"), "# Leak\nuniquesymlinktoken\n", "utf8");

      const linkedRoot = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-symlink-root-"));
      roots.push(linkedRoot);
      await symlink(outside, join(linkedRoot, "docs"), "dir");
      const linkedSearch = await runTool(
        DREAM_TOOL_NAMES.searchDocs,
        { query: "uniquesymlinktoken" },
        input({ projectRoot: linkedRoot }),
      );
      expect(textOf(linkedSearch)).toContain("total=0");
      expect(textOf(linkedSearch)).not.toContain("uniquesymlinktoken");
      const linkedRead = await runTool(
        DREAM_TOOL_NAMES.readDoc,
        { path: "docs/leak.md" },
        input({ projectRoot: linkedRoot }),
      );
      expect(linkedRead.isError).toBe(true);
      expect(textOf(linkedRead)).not.toContain("uniquesymlinktoken");

      const nestedRoot = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-symlink-nested-"));
      roots.push(nestedRoot);
      await mkdir(join(nestedRoot, "docs"), { recursive: true });
      await symlink(outside, join(nestedRoot, "docs", "linked"), "dir");
      const nestedSearch = await runTool(
        DREAM_TOOL_NAMES.searchDocs,
        { query: "uniquesymlinktoken" },
        input({ projectRoot: nestedRoot }),
      );
      expect(textOf(nestedSearch)).toContain("total=0");
      const nestedRead = await runTool(
        DREAM_TOOL_NAMES.readDoc,
        { path: "docs/linked/leak.md" },
        input({ projectRoot: nestedRoot }),
      );
      expect(nestedRead.isError).toBe(true);
      expect(textOf(nestedRead)).not.toContain("uniquesymlinktoken");
    },
  );

  it("refuses a readDoc offset past the end with a clear range error", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-eof-"));
    roots.push(root);
    await mkdir(join(root, "docs"), { recursive: true });
    await writeFile(join(root, "docs", "small.md"), "# Small\nline two\n", "utf8");
    const past = await runTool(
      DREAM_TOOL_NAMES.readDoc,
      { path: "docs/small.md", offset: 99 },
      input({ projectRoot: root }),
    );
    expect(past.isError).toBe(true);
    expect(textOf(past)).toContain("offset 99 is past the end");
    expect(textOf(past)).not.toContain("99-98");
  });

  it("budgets cumulative tool results against the model context", () => {
    expect(computeDreamToolResultBudget(undefined, 0)).toBe(DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS);
    expect(computeDreamToolResultBudget(30_000, 10_000)).toBe(47_232);
    expect(computeDreamToolResultBudget(32_000, 30_000)).toBe(MIN_DREAM_TOOL_RESULT_BUDGET_CHARS);
    expect(computeDreamToolResultBudget(200_000, 10_000)).toBe(MAX_DREAM_TOOL_RESULT_BUDGET_CHARS);
  });

  it("truncates a large read result once the per-run budget is spent", async () => {
    const state: DreamToolState = {
      current: input(),
      toolResultBudgetChars: 30,
    };
    const run = toolRunner(state);
    const first = await run(DREAM_TOOL_NAMES.readMemory, {
      location: "global",
      name: "pnpm",
    });
    expect(first.isError).toBeUndefined();
    const firstText = textOf(first);
    expect(firstText).toContain("[truncated: showed 30 of");
    expect(firstText).toContain("tool-result budget exhausted");
    expect(firstText).toContain("dream_finish_dream");

    const second = await run(DREAM_TOOL_NAMES.projectContext, {});
    expect(second.isError).toBeUndefined();
    expect(textOf(second)).toContain("Dream tool-result budget exhausted");
  });

  it("stages grouped proposals and finish creates pending bundles only", async () => {
    const fake = fakeProposalService();
    const state: DreamToolState = {
      current: input(),
      proposals: fake.service,
    };
    const run = toolRunner(state);
    const stagedUpsert = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
      scope: "global",
      category: "convention",
      name: "pnpm",
      description: "use pnpm",
      content: "Always use pnpm for installs.",
      reason: "captured preference",
      bundle: "runtime",
      summary: "Runtime preferences",
    });
    expect(stagedUpsert.isError).toBeUndefined();
    const stagedDelete = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeDelete, {
      scope: "global",
      name: "yarn",
      bundle: "runtime",
    });
    expect(stagedDelete.isError).toBeUndefined();
    expect(textOf(stagedDelete)).toContain("(2 total)");
    const stagedDomain = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpdateDomain, {
      name: "pi-plugin",
      description: "Pi plugin conventions",
      bundle: "domains",
      summary: "Clarify pi-plugin scope",
    });
    expect(stagedDomain.isError).toBeUndefined();

    const validated = await run(DREAM_PROPOSAL_TOOL_NAMES.validateProposal, {});
    expect(validated.isError).toBeUndefined();
    expect(textOf(validated)).toContain('bundle "runtime" (2 operation(s)): Runtime preferences');
    expect(textOf(validated)).toContain("#1 upsert global:pnpm [convention]");
    expect(textOf(validated)).toContain("#2 delete global:yarn");
    expect(textOf(validated)).toContain('bundle "domains" (1 operation(s))');
    expect(textOf(validated)).toContain('#1 update_domain "pi-plugin"');

    expect(fake.created).toHaveLength(0);
    const finished = await run(DREAM_PROPOSAL_TOOL_NAMES.finishDream, {
      report: "Final dream report.",
    });
    expect(finished.isError).toBeUndefined();
    expect(textOf(finished)).toContain("Pending proposal bundles (2)");
    expect(textOf(finished)).toContain("bundle-1");
    expect(textOf(finished)).toContain("bundle-2");
    expect(fake.created).toHaveLength(2);
    expect(fake.created[0]).toMatchObject({
      summary: "Runtime preferences",
      reason: "captured preference",
    });
    expect(fake.created[0]?.operations).toHaveLength(2);
    expect(fake.created[1]).toMatchObject({ summary: "Clarify pi-plugin scope" });
    const finishedResult = getFinishedDreamResult(state, state.current as DreamRunInput);
    expect(finishedResult?.report).toBe("Final dream report.");
    expect(finishedResult?.proposalBundles).toHaveLength(2);

    const afterFinish = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeDelete, {
      scope: "global",
      name: "pnpm",
    });
    expect(afterFinish.isError).toBe(true);
    expect(textOf(afterFinish)).toContain("already finished");
  });

  it("stages a move as one delete+upsert bundle and reports source errors", async () => {
    const fake = fakeProposalService();
    const state: DreamToolState = {
      current: input(),
      proposals: fake.service,
    };
    const run = toolRunner(state);
    const moved = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeMove, {
      fromScope: "domain",
      fromDomain: "pi-plugin",
      name: "widget height",
      toScope: "global",
      reason: "shared across projects",
    });
    expect(moved.isError).toBeUndefined();
    expect(textOf(moved)).toContain("Staged 2 operation(s)");
    const last = fake.validated.at(-1);
    expect(last?.operations).toMatchObject([
      {
        action: "delete",
        scope: "domain",
        domain: "pi-plugin",
        name: "widget height",
        reason: "shared across projects",
      },
      {
        action: "upsert",
        scope: "global",
        category: "convention",
        name: "widget height",
        description: "fixed content height",
        content: "Keep the panel height stable.",
        reason: "shared across projects",
      },
    ]);

    const missing = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeMove, {
      fromScope: "global",
      name: "missing",
      toScope: "domain",
    });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain('move source entry "missing" was not found');
    expect(textOf(missing)).toContain("Existing entries: pnpm");

    const inactive = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeMove, {
      fromScope: "domain",
      fromDomain: "java",
      name: "x",
      toScope: "global",
    });
    expect(inactive.isError).toBe(true);
    expect(textOf(inactive)).toContain('move source location "java" is not accessible');

    const badCategory = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
      scope: "global",
      category: "not-a-category",
      name: "x",
      description: "x",
      content: "x",
    });
    expect(badCategory.isError).toBe(true);
    expect(textOf(badCategory)).toContain("unknown entry category");
  });

  it("stages a merge as one bundle with the merged upsert and source deletes", async () => {
    const fake = fakeProposalService();
    const state: DreamToolState = {
      current: input(),
      proposals: fake.service,
    };
    const run = toolRunner(state);
    const staged = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeMerge, {
      scope: "global",
      category: "convention",
      name: "pnpm",
      description: "use pnpm",
      content: "Always use pnpm for installs; yarn and npm are removed.",
      remove: ["yarn", "npm"],
      reason: "merge duplicate package-manager memories",
    });
    expect(staged.isError).toBeUndefined();
    expect(textOf(staged)).toContain("Staged 3 operation(s)");
    expect(fake.validated.at(-1)?.summary).toBe("Merge yarn, npm into pnpm");
    expect(fake.validated.at(-1)?.operations).toMatchObject([
      {
        action: "upsert",
        scope: "global",
        category: "convention",
        name: "pnpm",
        description: "use pnpm",
        content: "Always use pnpm for installs; yarn and npm are removed.",
        reason: "merge duplicate package-manager memories",
      },
      {
        action: "delete",
        scope: "global",
        name: "yarn",
        reason: "merge duplicate package-manager memories",
      },
      {
        action: "delete",
        scope: "global",
        name: "npm",
        reason: "merge duplicate package-manager memories",
      },
    ]);

    const noRemove = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeMerge, {
      scope: "global",
      category: "convention",
      name: "pnpm",
      description: "use pnpm",
      content: "merged",
    });
    expect(noRemove.isError).toBe(true);
    expect(textOf(noRemove)).toContain("remove must be a non-empty array");

    const emptyRemove = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeMerge, {
      scope: "global",
      category: "convention",
      name: "pnpm",
      description: "use pnpm",
      content: "merged",
      remove: [],
    });
    expect(emptyRemove.isError).toBe(true);
    expect(textOf(emptyRemove)).toContain("remove must name at least one entry");

    const selfRemove = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeMerge, {
      scope: "global",
      category: "convention",
      name: "pnpm",
      description: "use pnpm",
      content: "merged",
      remove: ["pnpm", "yarn"],
    });
    expect(selfRemove.isError).toBe(true);
    expect(textOf(selfRemove)).toContain('must not include the merged entry name "pnpm"');

    const badCategory = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeMerge, {
      scope: "global",
      category: "wrong",
      name: "pnpm",
      description: "use pnpm",
      content: "merged",
      remove: ["yarn"],
    });
    expect(badCategory.isError).toBe(true);
    expect(textOf(badCategory)).toContain("unknown entry category");

    const validated = await run(DREAM_PROPOSAL_TOOL_NAMES.validateProposal, {});
    expect(validated.isError).toBeUndefined();
    expect(textOf(validated)).toContain("#1 upsert global:pnpm [convention]");
    expect(textOf(validated)).toContain("#2 delete global:yarn");
    expect(textOf(validated)).toContain("#3 delete global:npm");

    const finished = await run(DREAM_PROPOSAL_TOOL_NAMES.finishDream, {
      report: "Merged duplicate memories.",
    });
    expect(finished.isError).toBeUndefined();
    expect(fake.created.at(-1)?.operations).toHaveLength(3);
  });

  it("rolls back refused staging and refuses finish when validation fails", async () => {
    const fake = fakeProposalService();
    const state: DreamToolState = {
      current: input(),
      proposals: fake.service,
    };
    const run = toolRunner(state);
    fake.failNext("Simulated conflict.");
    const refused = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
      scope: "global",
      category: "convention",
      name: "pnpm",
      description: "use pnpm",
      content: "Always use pnpm.",
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("Proposal refused [E_CONFLICT]");
    expect(textOf(refused)).toContain("Nothing was staged");
    const validateEmpty = await run(DREAM_PROPOSAL_TOOL_NAMES.validateProposal, {});
    expect(validateEmpty.isError).toBe(true);
    expect(textOf(validateEmpty)).toContain("No proposals are staged");

    fake.clearFailure();
    const staged = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
      scope: "global",
      category: "convention",
      name: "pnpm",
      description: "use pnpm",
      content: "Always use pnpm.",
    });
    expect(staged.isError).toBeUndefined();

    fake.failNext("Simulated conflict.");
    const failedFinish = await run(DREAM_PROPOSAL_TOOL_NAMES.finishDream, {
      report: "Final report.",
    });
    expect(failedFinish.isError).toBe(true);
    expect(textOf(failedFinish)).toContain("Cannot finish dream");
    expect(textOf(failedFinish)).toContain("Simulated conflict");
    expect(fake.created).toHaveLength(0);

    fake.clearFailure();
    const emptyReport = await run(DREAM_PROPOSAL_TOOL_NAMES.finishDream, { report: "   " });
    expect(emptyReport.isError).toBe(true);
    expect(textOf(emptyReport)).toContain("report must be a non-empty string");
    expect(fake.created).toHaveLength(0);

    const reportOnlyState: DreamToolState = {
      current: input(),
      proposals: fake.service,
    };
    const reportOnly = await toolRunner(reportOnlyState)(DREAM_PROPOSAL_TOOL_NAMES.finishDream, {
      report: "Nothing to propose.",
    });
    expect(reportOnly.isError).toBeUndefined();
    expect(textOf(reportOnly)).toContain("No proposal bundles were staged.");
    expect(
      getFinishedDreamResult(reportOnlyState, reportOnlyState.current as DreamRunInput),
    ).toEqual({ report: "Nothing to propose.", proposalBundles: [] });
  });
  it("records bounded work-mode complaints without storing them as proposals", async () => {
    const state: DreamToolState = {
      current: input(),
      proposals: fakeProposalService().service,
    };
    const finished = await toolRunner(state)(DREAM_PROPOSAL_TOOL_NAMES.finishDream, {
      report: "Nothing to propose.",
      workModeComplaints: [
        "Tool results truncated early.\nRaise the budget.",
        "Too many mandatory checks.",
        "Tool results truncated early.\nRaise the budget.",
      ],
    });
    expect(finished.isError).toBeUndefined();
    expect(textOf(finished)).toContain("Work-mode complaints recorded (2).");
    expect(getFinishedDreamResult(state, state.current as DreamRunInput)).toEqual({
      report: "Nothing to propose.",
      proposalBundles: [],
      workModeComplaints: [
        "Tool results truncated early. Raise the budget.",
        "Too many mandatory checks.",
      ],
    });

    for (const bad of [
      "not an array",
      ["", "  "],
      Array.from({ length: 6 }, (_, index) => `complaint ${index}`),
      ["x".repeat(301)],
      [42],
      ["Use <dream_hint> style tags"],
    ]) {
      const invalidState: DreamToolState = {
        current: input(),
        proposals: fakeProposalService().service,
      };
      const refused = await toolRunner(invalidState)(DREAM_PROPOSAL_TOOL_NAMES.finishDream, {
        report: "Report.",
        workModeComplaints: bad,
      });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain("workModeComplaints");
      expect(
        getFinishedDreamResult(invalidState, invalidState.current as DreamRunInput),
      ).toBeUndefined();
    }
  });
  it("refuses staged proposals and finish when they match pending or refused bundles", async () => {
    for (const status of ["pending", "refused"] as const) {
      const fake = fakeProposalService();
      const state: DreamToolState = {
        current: input({
          proposalBundles: [
            proposalBundle({
              status,
              operations: [normalizedPnpmUpsert],
            }),
          ],
        }),
        proposals: fake.service,
      };
      const run = toolRunner(state);
      const refused = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
        scope: "global",
        category: "convention",
        name: "pnpm",
        description: "use pnpm",
        content: "Always use pnpm for installs.",
        summary: "Runtime preferences",
      });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain("Proposal refused [E_STALE]");
      expect(textOf(refused)).toContain(
        status === "refused" ? "previously refused" : "already pending",
      );
      expect(textOf(refused)).toContain("Nothing was staged");
      const afterRefusal = await run(DREAM_PROPOSAL_TOOL_NAMES.validateProposal, {});
      expect(afterRefusal.isError).toBe(true);
      expect(textOf(afterRefusal)).toContain("No proposals are staged");
    }

    const fake = fakeProposalService();
    const current = input();
    const state: DreamToolState = {
      current,
      proposals: fake.service,
    };
    const run = toolRunner(state);
    const staged = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
      scope: "global",
      category: "convention",
      name: "pnpm",
      description: "use pnpm",
      content: "Always use pnpm for installs.",
      summary: "Runtime preferences",
    });
    expect(staged.isError).toBeUndefined();
    (current as { proposalBundles?: readonly ProposalBundle[] }).proposalBundles = [
      proposalBundle({ status: "refused", operations: [normalizedPnpmUpsert] }),
    ];
    const validate = await run(DREAM_PROPOSAL_TOOL_NAMES.validateProposal, {});
    expect(validate.isError).toBe(true);
    expect(textOf(validate)).toContain("Proposal validation failed");
    expect(textOf(validate)).toContain("E_STALE");
    expect(textOf(validate)).toContain("previously refused");
    const finish = await run(DREAM_PROPOSAL_TOOL_NAMES.finishDream, {
      report: "Final report.",
    });
    expect(finish.isError).toBe(true);
    expect(textOf(finish)).toContain("Cannot finish dream");
    expect(textOf(finish)).toContain("previously refused");
    expect(fake.created).toHaveLength(0);
    expect(state.run?.finished).toBeUndefined();
  });

  it("charges proposal arguments and results to the tool budget without blocking finish", async () => {
    const fake = fakeProposalService();
    const args = {
      scope: "global",
      category: "convention",
      name: "pnpm",
      description: "use pnpm",
      content: "x".repeat(80),
      summary: "Budget test",
    };
    const state: DreamToolState = {
      current: input(),
      proposals: fake.service,
      toolResultBudgetChars: JSON.stringify(args).length + 5,
    };
    const run = toolRunner(state);
    const staged = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, args);
    expect(staged.isError).toBeUndefined();
    expect(textOf(staged)).toContain("Staged 1 operation(s)");
    expect(textOf(staged)).not.toContain("budget exhausted");
    expect(fake.validated).toHaveLength(1);
    expect(state.run?.remainingChars).toBe(0);

    const finish = await run(DREAM_PROPOSAL_TOOL_NAMES.finishDream, { report: "Done." });
    expect(finish.isError).toBeUndefined();
    expect(textOf(finish)).toContain("Pending proposal bundles (1)");
    expect(getFinishedDreamResult(state, state.current as DreamRunInput)?.report).toBe("Done.");
  });
  it("keeps proposal staging and validation usable after the read-only budget is exhausted", async () => {
    const fake = fakeProposalService();
    const state: DreamToolState = {
      current: input(),
      proposals: fake.service,
      toolResultBudgetChars: 10,
    };
    const run = toolRunner(state);
    const read = await run(DREAM_TOOL_NAMES.readMemory, {
      location: "global",
      name: "pnpm",
    });
    expect(textOf(read)).toContain("tool-result budget exhausted");
    expect(state.run?.remainingChars).toBe(0);

    const stagedUpsert = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
      scope: "global",
      category: "convention",
      name: "pnpm",
      description: "use pnpm",
      content: "Always use pnpm for installs.",
      bundle: "runtime",
      summary: "Runtime preferences",
    });
    expect(stagedUpsert.isError).toBeUndefined();
    expect(textOf(stagedUpsert)).toContain("Staged 1 operation(s)");

    const stagedDelete = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeDelete, {
      scope: "global",
      name: "yarn",
      bundle: "runtime",
    });
    expect(stagedDelete.isError).toBeUndefined();

    const stagedMove = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeMove, {
      fromScope: "global",
      name: "pnpm",
      toScope: "domain",
      toDomain: "pi-plugin",
      bundle: "moves",
      summary: "Move pnpm",
    });
    expect(stagedMove.isError).toBeUndefined();

    const stagedCreateDomain = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeCreateDomain, {
      name: "creative-writing",
      description: "Writing conventions",
      bundle: "domain",
    });
    expect(stagedCreateDomain.isError).toBeUndefined();

    const stagedUpdateDomain = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpdateDomain, {
      name: "creative-writing",
      description: "Writing conventions shared",
      bundle: "domain",
    });
    expect(stagedUpdateDomain.isError).toBeUndefined();

    const validated = await run(DREAM_PROPOSAL_TOOL_NAMES.validateProposal, {});
    expect(validated.isError).toBeUndefined();
    expect(textOf(validated)).toContain("Proposal validation passed");

    const finish = await run(DREAM_PROPOSAL_TOOL_NAMES.finishDream, { report: "Done." });
    expect(finish.isError).toBeUndefined();
    expect(textOf(finish)).toContain("Pending proposal bundles (3)");
    expect(fake.created).toHaveLength(3);
  });

  it("withdraws a whole staged bundle without saving it", async () => {
    const fake = fakeProposalService();
    const state: DreamToolState = {
      current: input(),
      proposals: fake.service,
    };
    const run = toolRunner(state);
    const runtimeUpsert = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
      scope: "global",
      category: "convention",
      name: "pnpm",
      description: "use pnpm",
      content: "Always use pnpm for installs.",
      bundle: "runtime",
      summary: "Runtime preferences",
    });
    expect(runtimeUpsert.isError).toBeUndefined();
    const runtimeDelete = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeDelete, {
      scope: "global",
      name: "yarn",
      bundle: "runtime",
    });
    expect(runtimeDelete.isError).toBeUndefined();
    const other = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
      scope: "global",
      category: "convention",
      name: "vitest",
      description: "use vitest",
      content: "Always use vitest for tests.",
      bundle: "other",
      summary: "Test tooling",
    });
    expect(other.isError).toBeUndefined();

    const missingArgs = await run(DREAM_PROPOSAL_TOOL_NAMES.withdrawProposal, {});
    expect(missingArgs.isError).toBe(true);
    expect(textOf(missingArgs)).toContain("exactly one of bundle");
    const bothArgs = await run(DREAM_PROPOSAL_TOOL_NAMES.withdrawProposal, {
      bundle: "runtime",
      id: "bundle-pending-1",
    });
    expect(bothArgs.isError).toBe(true);
    const unknown = await run(DREAM_PROPOSAL_TOOL_NAMES.withdrawProposal, { bundle: "missing" });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain('No staged bundle named "missing"');

    const withdrawn = await run(DREAM_PROPOSAL_TOOL_NAMES.withdrawProposal, {
      bundle: "runtime",
      reason: "now documented",
    });
    expect(withdrawn.isError).toBeUndefined();
    expect(textOf(withdrawn)).toContain(
      'Withdrew staged proposal bundle "runtime" (2 operation(s))',
    );
    expect(state.run?.groups.has("runtime")).toBe(false);
    expect(state.run?.groups.has("other")).toBe(true);

    const validated = await run(DREAM_PROPOSAL_TOOL_NAMES.validateProposal, {});
    expect(validated.isError).toBeUndefined();
    expect(textOf(validated)).toContain('bundle "other"');
    expect(textOf(validated)).not.toContain('bundle "runtime"');

    const finished = await run(DREAM_PROPOSAL_TOOL_NAMES.finishDream, { report: "Done." });
    expect(finished.isError).toBeUndefined();
    expect(fake.created).toHaveLength(1);
    expect(fake.created[0]?.summary).toBe("Test tooling");

    const afterFinish = await run(DREAM_PROPOSAL_TOOL_NAMES.withdrawProposal, {
      bundle: "other",
    });
    expect(afterFinish.isError).toBe(true);
    expect(textOf(afterFinish)).toContain("already finished");
  });

  it("withdraws a persisted pending bundle by id through the proposal service", async () => {
    const fake = fakeProposalService();
    const state: DreamToolState = {
      current: input(),
      proposals: fake.service,
    };
    const run = toolRunner(state);
    const withdrawn = await run(DREAM_PROPOSAL_TOOL_NAMES.withdrawProposal, {
      id: "bundle-pending-1",
      reason: "documented in docs/adr/0062",
    });
    expect(withdrawn.isError).toBeUndefined();
    expect(textOf(withdrawn)).toContain(
      'Withdrew pending proposal bundle "bundle-pending-1" (1 operation(s))',
    );
    expect(fake.withdrawn).toEqual([
      { id: "bundle-pending-1", reason: "documented in docs/adr/0062" },
    ]);

    fake.failWithdraw("Review item already has decision confirmed and cannot be withdrawn.");
    const refused = await run(DREAM_PROPOSAL_TOOL_NAMES.withdrawProposal, {
      id: "bundle-pending-2",
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("Withdraw refused [E_STALE]");
    expect(textOf(refused)).toContain("already has decision confirmed");
    fake.clearWithdrawFailure();
  });

  it("refuses documented duplicate proposals and lets the model withdraw a now-documented staged bundle", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-documented-"));
    roots.push(root);
    await mkdir(join(root, "docs"), { recursive: true });
    const documentedFact =
      "Pending review cards must show one accent color and never color-code scopes or actions.";
    await writeFile(
      join(root, "docs", "adr-doc.md"),
      `# ADR\n\n😀 café\n\n${documentedFact}\n`,
      "utf8",
    );
    const fake = fakeProposalService();
    const state: DreamToolState = {
      current: input({ projectRoot: root }),
      proposals: fake.service,
    };
    const run = toolRunner(state);

    const duplicate = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
      scope: "global",
      category: "convention",
      name: "Pending review panel uses one accent color",
      description: "Pending review panel color constraint",
      content: documentedFact,
    });
    expect(duplicate.isError).toBe(true);
    const duplicateText = textOf(duplicate);
    expect(duplicateText).toContain("duplicates documented content");
    expect(duplicateText).toContain("docs/adr-doc.md:5");
    expect(duplicateText).toContain("dream_withdraw_proposal");
    expect(duplicateText).toContain("Nothing was staged");
    expect(fake.created).toHaveLength(0);
    expect(state.run?.groups.size ?? 0).toBe(0);

    const staged = await run(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert, {
      scope: "global",
      category: "convention",
      name: "Run the full test suite",
      description: "Test gate before committing",
      content: "Always run the full test suite before committing changes.",
      bundle: "docs-covered",
    });
    expect(staged.isError).toBeUndefined();

    await writeFile(
      join(root, "docs", "adr-doc.md"),
      "# ADR\n\nAlways run the full test suite before committing changes.\n",
      "utf8",
    );
    const validated = await run(DREAM_PROPOSAL_TOOL_NAMES.validateProposal, {});
    expect(validated.isError).toBe(true);
    expect(textOf(validated)).toContain("duplicates documented content");
    expect(textOf(validated)).toContain("dream_withdraw_proposal");

    const blockedFinish = await run(DREAM_PROPOSAL_TOOL_NAMES.finishDream, {
      report: "Report.",
    });
    expect(blockedFinish.isError).toBe(true);
    expect(textOf(blockedFinish)).toContain("Cannot finish dream");
    expect(fake.created).toHaveLength(0);

    const withdrawn = await run(DREAM_PROPOSAL_TOOL_NAMES.withdrawProposal, {
      bundle: "docs-covered",
      reason: "documented in docs/adr-doc.md",
    });
    expect(withdrawn.isError).toBeUndefined();
    const reportOnly = await run(DREAM_PROPOSAL_TOOL_NAMES.finishDream, {
      report: "Everything proposed was documented; nothing to save.",
    });
    expect(reportOnly.isError).toBeUndefined();
    expect(textOf(reportOnly)).toContain("No proposal bundles were staged.");
  });

  it("does not read project .llm-wiki content through dream_search_docs", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-wiki-"));
    roots.push(root);
    await mkdir(join(root, ".llm-wiki", "wiki"), { recursive: true });
    await writeFile(
      join(root, ".llm-wiki", "wiki", "page.md"),
      "# Wiki\nuniquewikionlytoken\n",
      "utf8",
    );
    const result = await runTool(
      DREAM_TOOL_NAMES.searchDocs,
      { query: "uniquewikionlytoken" },
      input({ projectRoot: root }),
    );
    expect(textOf(result)).toContain("total=0");
    expect(textOf(result)).not.toContain("uniquewikionlytoken");
  });
});
