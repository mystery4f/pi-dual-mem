/**
 * Direct tests for the dream toolbox seam: action-group methods are called
 * with explicit session context and per-run state, without the pi tool
 * registration layer.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  BundleOperation,
  BundleProposalInput,
  ProposalBundle,
} from "../../src/bundle-store.js";
import type { CaptureRecord } from "../../src/capture-store.js";
import {
  beginDreamToolRun,
  createDreamToolRunState,
  type DreamToolState,
  getFinishedDreamResult,
  getStagedDreamProposalKeys,
  resolveDreamToolInvocation,
} from "../../src/dream/tool-state.js";
import { DreamToolbox } from "../../src/dream/toolbox.js";
import type {
  DreamDomainSnapshot,
  DreamEntrySnapshot,
  DreamLibrarySnapshot,
} from "../../src/dream-prompt.js";
import type { DreamProposalService } from "../../src/dream-proposals.js";
import type { DreamRunInput } from "../../src/dream-validation.js";
import { PROFILE_DOCUMENT_NAME } from "../../src/library-descriptions.js";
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

function textOf(result: { output?: readonly { type: string; text?: string }[] }): string {
  return (result.output ?? [])
    .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("\n");
}

function fakeProposalService(profileWritePolicy: "auto" | "confirm" = "auto") {
  const validated: BundleProposalInput[] = [];
  const created: BundleProposalInput[] = [];
  const applied: BundleProposalInput[] = [];
  const withdrawn: { id: string; reason?: string }[] = [];
  const normalize = (proposal: BundleProposalInput): BundleOperation[] =>
    proposal.operations.map(
      (operation) => ({ ...operation, baseline: "test-baseline" }) as BundleOperation,
    );
  const service: DreamProposalService = {
    async validate(proposal) {
      validated.push(proposal);
      return { ok: true, value: { operations: normalize(proposal) } };
    },
    async create(proposal) {
      created.push(proposal);
      const bundle: ProposalBundle = {
        version: 1,
        id: `bundle-${created.length}`,
        projectKey: "project-key",
        summary: proposal.summary,
        ...(proposal.reason === undefined ? {} : { reason: proposal.reason }),
        operations: normalize(proposal),
        status: "pending",
        source: "dream",
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z",
      };
      return { ok: true, value: bundle };
    },
    async apply(proposal) {
      applied.push(proposal);
      const bundle: ProposalBundle = {
        version: 1,
        id: `applied-${applied.length}`,
        projectKey: "project-key",
        summary: proposal.summary,
        operations: normalize(proposal),
        status: "pending",
        source: "dream",
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z",
      };
      return { ok: true, value: bundle };
    },
    async withdraw(id, options) {
      withdrawn.push({ id, ...(options?.reason === undefined ? {} : { reason: options.reason }) });
      return { ok: false, code: "E_STALE", message: "not used in this fixture" };
    },
    profileWritePolicy,
  };
  return { service, validated, created, applied, withdrawn };
}

describe("dream toolbox direct seam", () => {
  const roots: string[] = [];

  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  it("reads investigation results from explicit session context and run state", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-toolbox-"));
    roots.push(root);
    await mkdir(join(root, "docs"), { recursive: true });
    await writeFile(join(root, "docs", "adr-toolbox.md"), "# ADR\ntoolbox direct seam\n", "utf8");

    const current = input({ projectRoot: root });
    const run = createDreamToolRunState(current);
    const toolbox = new DreamToolbox({ input: current });

    const domains = await toolbox.investigation.listDomains(run);
    expect(textOf(domains)).toContain("shared domains defined: 2 (active in this project: 1)");
    expect(textOf(domains)).toContain("- java [inactive, default, built-in] entries=0");
    expect(domains.isError).toBeUndefined();

    const context = await toolbox.investigation.projectContext(run);
    expect(textOf(context)).toContain("projectKey: project-key");
    expect(textOf(context)).toContain("2 active candidate(s), 0 proposal bundle(s)");

    const memories = await toolbox.investigation.searchMemories(run, { query: "pnpm" });
    expect(textOf(memories)).toContain("memory matches: total=1");
    expect(textOf(memories)).toContain("[global] pnpm");

    const read = await toolbox.investigation.readMemory(run, {
      location: "global",
      name: "pnpm",
    });
    expect(textOf(read)).toContain("body:\nAlways use pnpm for installs.");

    const captures = await toolbox.investigation.searchCaptures(run, { status: "active" });
    expect(textOf(captures)).toContain("capture matches: scope=window");
    expect(textOf(captures)).toContain("total=1");

    const capture = await toolbox.investigation.readCapture(run, { id: "cap-1" });
    expect(textOf(capture)).toContain("kind: user");
    expect(textOf(capture)).toContain("text: use pnpm");

    const candidates = await toolbox.investigation.listCandidates(run, { status: "refused" });
    expect(textOf(candidates)).toContain("dream-refused [refused]");

    const duplicates = await toolbox.investigation.findDuplicates(run, {});
    expect(textOf(duplicates)).toContain("duplicate clusters:");

    const stats = await toolbox.investigation.memoryStats(run);
    expect(textOf(stats)).toContain("entries=1, index=40/12000");

    const docs = await toolbox.investigation.searchDocs(run, { query: "toolbox" });
    expect(textOf(docs)).toContain("docs/adr-toolbox.md:2: toolbox direct seam");

    const doc = await toolbox.investigation.readDoc(run, { path: "docs/adr-toolbox.md" });
    expect(textOf(doc)).toContain("document: docs/adr-toolbox.md (lines 1-3 of 3)");

    const refused = await toolbox.investigation.readDoc(run, { path: "../outside.md" });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("Refused path");
  });

  it("budgets read results on the explicit run state and delegates proposal errors", async () => {
    const current = input();
    const run = createDreamToolRunState(current, 30);
    const toolbox = new DreamToolbox({ input: current });

    const first = await toolbox.investigation.readMemory(run, {
      location: "global",
      name: "pnpm",
    });
    expect(textOf(first)).toContain("[truncated: showed 30 of");
    expect(run.remainingChars).toBe(0);

    const second = await toolbox.investigation.projectContext(run);
    expect(textOf(second)).toContain("Dream tool-result budget exhausted");

    const unavailableProposal = await toolbox.proposals.proposeDelete(run, {
      scope: "global",
      name: "pnpm",
    });
    expect(textOf(unavailableProposal)).toContain(
      "Dream proposal tools are unavailable because the proposal backend is not configured for this run.",
    );
    expect(unavailableProposal.isError).toBe(true);
  });

  it("stages, validates and finishes pending proposal writes for the run", async () => {
    const fake = fakeProposalService();
    const current = input();
    const run = createDreamToolRunState(current);
    const toolbox = new DreamToolbox({ input: current, proposals: fake.service });

    const stagedUpsert = await toolbox.proposals.proposeUpsert(run, {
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
    expect(textOf(stagedUpsert)).toContain('Staged 1 operation(s) in bundle "runtime"');

    const stagedDelete = await toolbox.proposals.proposeDelete(run, {
      scope: "global",
      name: "yarn",
      bundle: "runtime",
    });
    expect(stagedDelete.isError).toBeUndefined();
    expect(textOf(stagedDelete)).toContain("(2 total)");
    expect(getStagedDreamProposalKeys({ run }, current)).toEqual(["runtime"]);

    const validated = await toolbox.validation.validateProposal(run, {});
    expect(validated.isError).toBeUndefined();
    expect(textOf(validated)).toContain('bundle "runtime" (2 operation(s)): Runtime preferences');
    expect(textOf(validated)).toContain("#1 upsert global:pnpm [convention]");

    expect(fake.created).toHaveLength(0);
    const finished = await toolbox.finishing.finishDream(run, {
      report: "Final dream report.",
    });
    expect(finished.isError).toBeUndefined();
    expect(textOf(finished)).toContain("Pending proposal bundles (1)");
    expect(finished.control).toEqual({ terminate: true });
    expect(fake.created).toHaveLength(1);
    expect(fake.created[0]?.operations).toHaveLength(2);
    expect(fake.applied).toHaveLength(0);
    expect(getStagedDreamProposalKeys({ run }, current)).toEqual([]);
    expect(getFinishedDreamResult({ run }, current)).toEqual({
      report: "Final dream report.",
      proposalBundles: [expect.objectContaining({ id: "bundle-1", status: "pending" })],
    });
    expect(run.finished?.bundles[0]?.id).toBe("bundle-1");
  });

  it("short-circuits proposal requests through the shared parser", async () => {
    const fake = fakeProposalService();
    const current = input();
    const run = createDreamToolRunState(current);
    const toolbox = new DreamToolbox({ input: current, proposals: fake.service });

    const badCategory = await toolbox.proposals.proposeUpsert(run, {
      scope: "global",
      category: "not-a-category",
      name: "pnpm",
      description: "use pnpm",
      content: "Always use pnpm for installs.",
    });
    expect(badCategory.isError).toBe(true);
    expect(textOf(badCategory)).toBe(
      'Proposal refused [E_INVALID]: unknown entry category "not-a-category"; allowed: preference, architecture, decision, convention, gotcha, workflow.',
    );

    const badScope = await toolbox.proposals.proposeDelete(run, {
      scope: "bogus",
      name: "pnpm",
    });
    expect(badScope.isError).toBe(true);
    expect(textOf(badScope)).toBe('scope must be "global", "domain", or "profile".');
    expect(fake.validated).toHaveLength(0);

    const finished = await toolbox.finishing.finishDream(run, { report: "Nothing left." });
    expect(finished.isError).toBeUndefined();
    const afterFinish = await toolbox.proposals.proposeCreateDomain(run, {
      name: "runtime",
      description: "Runtime domain",
    });
    expect(afterFinish.isError).toBe(true);
    expect(textOf(afterFinish)).toBe(
      "Dream already finished in this run; no more proposals can be staged.",
    );
  });

  it("applies a profile document bundle directly and records no pending bundle", async () => {
    const fake = fakeProposalService();
    const current = input();
    const run = createDreamToolRunState(current);
    const toolbox = new DreamToolbox({ input: current, proposals: fake.service });

    const staged = await toolbox.proposals.proposeUpsert(run, {
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "User persona summary",
      content: "Concise persona body.",
      bundle: "profile-doc",
      summary: "Update persona document",
    });
    expect(staged.isError).toBeUndefined();

    const finished = await toolbox.finishing.finishDream(run, {
      report: "Updated persona document.",
    });
    expect(finished.isError).toBeUndefined();
    expect(textOf(finished)).toContain("Applied directly (profile document)");
    expect(textOf(finished)).toContain("Pending proposal bundles (0)");
    expect(fake.applied).toHaveLength(1);
    expect(fake.created).toHaveLength(0);
  });
  it("keeps a profile document bundle pending under the profile confirm policy", async () => {
    const fake = fakeProposalService("confirm");
    const current = input();
    const run = createDreamToolRunState(current);
    const toolbox = new DreamToolbox({ input: current, proposals: fake.service });

    const staged = await toolbox.proposals.proposeUpsert(run, {
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "User persona summary",
      content: "Concise persona body.",
      bundle: "profile-doc",
      summary: "Update persona document",
    });
    expect(staged.isError).toBeUndefined();

    const finished = await toolbox.finishing.finishDream(run, {
      report: "Updated persona document.",
    });
    expect(finished.isError).toBeUndefined();
    expect(textOf(finished)).toContain("Pending proposal bundles (1)");
    expect(textOf(finished)).not.toContain("Applied directly (profile document)");
    expect(fake.applied).toHaveLength(0);
    expect(fake.created).toHaveLength(1);
  });

  it("scans finish work-mode complaints for tag and format-character safety", async () => {
    const fake = fakeProposalService();
    const current = input();
    const run = createDreamToolRunState(current);
    const toolbox = new DreamToolbox({ input: current, proposals: fake.service });

    const tagged = await toolbox.finishing.finishDream(run, {
      report: "Report.",
      workModeComplaints: ["Use <dream_hint> tags"],
    });
    expect(tagged.isError).toBe(true);
    expect(textOf(tagged)).toContain("workModeComplaints");
    expect(textOf(tagged)).toContain("tag-like fragment");
    expect(run.finished).toBeUndefined();

    const invisible = await toolbox.finishing.finishDream(run, {
      report: "Report.",
      workModeComplaints: ["hidden\u200bformat"],
    });
    expect(invisible.isError).toBe(true);
    expect(textOf(invisible)).toContain("invisible Unicode format character (U+200B)");
    expect(run.finished).toBeUndefined();
    expect(getFinishedDreamResult({ run }, current)).toBeUndefined();
  });

  it("keeps the DreamToolState launch lifecycle returning the toolbox finish result", async () => {
    const fake = fakeProposalService();
    const current = input();
    const state: DreamToolState = {};
    beginDreamToolRun(state, current, 1_000);
    expect(state.current).toBe(current);
    expect(state.run).toBeUndefined();

    const active = resolveDreamToolInvocation(state);
    if (active === undefined) throw new Error("missing active dream invocation");
    expect(active.input).toBe(current);
    expect(state.run).toBe(active.run);
    const toolbox = new DreamToolbox({ input: current, proposals: fake.service });
    const finished = await toolbox.finishing.finishDream(active.run, {
      report: "Report-only dream.",
    });
    expect(finished.isError).toBeUndefined();
    expect(textOf(finished)).toContain("No proposal bundles were staged.");
    expect(getFinishedDreamResult(state, current)).toEqual({
      report: "Report-only dream.",
      proposalBundles: [],
    });
    expect(getStagedDreamProposalKeys(state, current)).toEqual([]);
  });
});
