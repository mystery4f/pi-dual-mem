/**
 * Profile persona document contract: rendering, fixed-name upsert enforcement,
 * write policy behavior of document writes, body limit, and dream bundle handling.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { confirmBundle } from "../../src/bundle-transaction.js";
import { ChangeLog } from "../../src/changes.js";
import { loadConfig } from "../../src/config.js";
import { DomainLayout } from "../../src/domain-store.js";
import { DomainStores } from "../../src/domain-stores.js";
import type { DreamToolState } from "../../src/dream/tool-state.js";
import { DREAM_PROPOSAL_TOOL_NAMES } from "../../src/dream-prompt.js";
import { createBundleDreamProposalService } from "../../src/dream-proposals.js";
import { createDreamToolExtension } from "../../src/dream-tools.js";
import type { DreamRunInput } from "../../src/dream-validation.js";
import { hostScopedPath } from "../../src/host-file.js";
import piDualMemExtension from "../../src/index.js";
import { PROFILE_DOCUMENT_NAME } from "../../src/library-descriptions.js";
import { ReviewStore } from "../../src/review-store.js";
import { seedProjectConfig, seedUserConfig } from "../support/config.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";
import { resolvePendingViaPanel } from "../support/pending-panel.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

const PERSONA_SECTIONS = [
  "核心定位与关注领域",
  "思维与工作方式",
  "沟通与表达风格",
  "优势、盲区与潜在摩擦点",
  "给 Agent 的协作指南",
];

const PERSONA_OPENERS = ["Kilo", "Lima", "Mike", "November", "Oscar"];
const PERSONA_FACTS: ReadonlyArray<readonly [string, string]> = [
  ["Alpha", "Bravo"],
  ["Charlie", "Delta"],
  ["Echo", "Foxtrot"],
  ["Golf", "Hotel"],
  ["India", "Juliet"],
];

function personaBody(): string {
  return [
    "# 用户画像",
    "",
    ...PERSONA_SECTIONS.flatMap((heading, index) => [
      `## ${heading}`,
      `summary: ${PERSONA_OPENERS[index] ?? "Opening"} opening.`,
      "",
      "**明确表达过的偏好**",
      `- ${PERSONA_FACTS[index]?.[0] ?? "Alpha"} preference.`,
      "",
      "**从行为中推断出的习惯**",
      `- ${PERSONA_FACTS[index]?.[1] ?? "Bravo"} habit.`,
    ]),
  ].join("\n");
}

async function setupExtension(settings: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-profile-doc-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...settings });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  return { root, dataDir, agentDir, fake };
}

async function callUpsert(fake: ReturnType<typeof createFakePi>, args: Record<string, unknown>) {
  const tool = fake.tools.get("dual_mem_upsert");
  if (tool === undefined) throw new Error("missing dual_mem_upsert");
  return tool.execute(
    "profile-call",
    args,
    undefined,
    undefined,
    createFakeContext({ sessionId: "profile-session" }),
  );
}

function resultText(result: unknown): string {
  const shaped = result as
    | {
        content?: Array<{ type: string; text?: string }>;
        output?: Array<{ type: string; text?: string }>;
      }
    | undefined;
  const content = shaped?.content ?? shaped?.output;
  return content?.map((item) => item.text ?? "").join("\n") ?? "";
}

async function profileEntryFiles(dataDir: string): Promise<string[]> {
  try {
    return (await readdir(join(dataDir, "profile", "entries"))).filter((file) =>
      file.endsWith(".md"),
    );
  } catch {
    return [];
  }
}
describe("profile persona document", () => {
  it("renders the full persona document body in dual-mem-profile without a read hint", async () => {
    const { fake } = await setupExtension({ writePolicy: { profile: "auto" } });
    const body = personaBody();
    const result = await callUpsert(fake, {
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "User persona summary",
      content: body,
    });
    expect(result?.isError).toBeFalsy();

    const event = createBeforeAgentStartEvent();
    await fake.emit(
      "before_agent_start",
      event,
      createFakeContext({ sessionId: "session-render" }),
    );
    const sections = event.systemPromptOptions.sections as Record<string, string>;
    const profile = sections["dual-mem-profile"] ?? "";
    for (const line of body.split("\n").filter((item) => item.trim() !== "")) {
      expect(profile).toContain(line);
    }
    expect(profile).not.toContain("full text: dual_mem_read");
  });

  it("refreshes the injected profile after the persona document is edited on disk", async () => {
    const { fake, dataDir } = await setupExtension({ writePolicy: { profile: "auto" } });
    const result = await callUpsert(fake, {
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "User persona summary",
      content: personaBody(),
    });
    expect(result?.isError).toBeFalsy();
    const ctx = createFakeContext({ sessionId: "session-file-edit" });
    const first = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", first, ctx);
    const firstProfile =
      (first.systemPromptOptions.sections as Record<string, string>)["dual-mem-profile"] ?? "";
    expect(firstProfile).toContain("## 核心定位与关注领域");
    expect(firstProfile.startsWith("path: profile/entries/user-persona.md\n\n")).toBe(true);

    const personaFile = join(dataDir, "profile", "entries", "user-persona.md");
    const existing = await readFile(personaFile, "utf8");
    const frontmatter = existing.slice(0, existing.indexOf("\n---", 3) + 4);
    await writeFile(
      personaFile,
      `${frontmatter}\n\n# Persona\n\n## Core\nsummary: Edited on disk.\nBody edited directly.`,
      "utf8",
    );
    const second = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", second, ctx);
    const secondProfile =
      (second.systemPromptOptions.sections as Record<string, string>)["dual-mem-profile"] ?? "";
    expect(secondProfile).toContain("Edited on disk.");
    expect(secondProfile.startsWith("path: profile/entries/user-persona.md\n\n")).toBe(true);
  });

  it("refuses a direct profile upsert with any name other than the document name", async () => {
    const { fake } = await setupExtension();
    const result = await callUpsert(fake, {
      scope: "profile",
      category: "preference",
      name: "some other preference",
      description: "other",
      content: "Atomic fact that must not become a second profile entry.",
    });
    expect(result?.isError).toBe(true);
    expect(resultText(result)).toContain("E_PROFILE_DOCUMENT_NAME");
    expect(resultText(result)).toContain(PROFILE_DOCUMENT_NAME);
  });

  it("holds a document upsert as pending under writePolicy.profile confirm and writes only on confirmation", async () => {
    const { root, fake, dataDir } = await setupExtension({ writePolicy: { profile: "confirm" } });
    const result = await callUpsert(fake, {
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "User persona summary",
      content: personaBody(),
    });
    expect(result?.isError).toBeFalsy();
    const details = result?.details as { pendingId?: string } | undefined;
    expect(details?.pendingId).toMatch(/^pending-\d+$/);
    expect(resultText(result)).toContain("Pending confirmation");
    expect(await profileEntryFiles(dataDir)).toHaveLength(0);

    const confirmed = await resolvePendingViaPanel(
      fake,
      createFakeContext({ cwd: root, sessionId: "profile-confirm" }),
      "confirm",
    );
    expect(confirmed.message).toContain("Saved");
    const files = await profileEntryFiles(dataDir);
    expect(files).toHaveLength(1);
    const saved = await readFile(join(dataDir, "profile", "entries", files[0] as string), "utf8");
    expect(saved).toContain("## 核心定位与关注领域");
    expect(saved).toContain("summary: Kilo opening.");
    const changes = (await readFile(hostScopedPath(dataDir, "changes", ".jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { scope?: string; operation?: string });
    expect(changes.at(-1)).toMatchObject({ scope: "profile", operation: "upsert" });
  });

  it("refuses a direct profile upsert with repeated persona facts", async () => {
    const { fake, dataDir } = await setupExtension({ writePolicy: { profile: "auto" } });
    const content = [
      "# Persona",
      "",
      "## Core",
      "summary: Prefers concise replies.",
      "",
      "- Prefers concise replies.",
    ].join("\n");
    const result = await callUpsert(fake, {
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "User persona summary",
      content,
    });
    expect(result?.isError).toBe(true);
    expect(resultText(result)).toContain("E_PROFILE_DOCUMENT_STYLE");
    expect(await profileEntryFiles(dataDir)).toHaveLength(0);
  });

  it("writes a document upsert directly under writePolicy.profile auto", async () => {
    const { fake, dataDir } = await setupExtension({ writePolicy: { profile: "auto" } });
    const result = await callUpsert(fake, {
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "User persona summary",
      content: personaBody(),
    });
    expect(result?.isError).toBeFalsy();
    const details = result?.details as { pendingId?: string; action?: string } | undefined;
    expect(details?.pendingId).toBeUndefined();
    expect(details?.action).not.toBe("pending");
    expect(resultText(result)).not.toContain("Pending confirmation");
    expect(await profileEntryFiles(dataDir)).toHaveLength(1);
  });
  it("refuses a document upsert when writePolicy.profile is off", async () => {
    const { fake, dataDir } = await setupExtension({ writePolicy: { profile: "off" } });
    const result = await callUpsert(fake, {
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "User persona summary",
      content: personaBody(),
    });
    expect(result?.isError).toBe(true);
    expect(resultText(result)).toContain("disabled");
    expect(await profileEntryFiles(dataDir)).toHaveLength(0);
  });

  it("enforces the 2,000-character profile limit independently of the 4,000 default", async () => {
    const { fake } = await setupExtension({ writePolicy: { profile: "auto" } });
    const accepted = await callUpsert(fake, {
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "At limit body fixture check",
      content: "x".repeat(2000),
    });
    expect(accepted?.isError).toBeFalsy();
    const refused = await callUpsert(fake, {
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "Oversized body fixture check",
      content: "x".repeat(2001),
    });
    expect(refused?.isError).toBe(true);
    expect(resultText(refused)).toContain("2000");
  });

  it("leaves non-profile entries on the 4,000-character default", async () => {
    const { fake } = await setupExtension();
    const result = await callUpsert(fake, {
      scope: "global",
      category: "convention",
      name: "long global entry",
      description: "Long entry fixture",
      content: "x".repeat(2001),
    });
    expect(result?.isError).toBeFalsy();
  });

  it("applies a lower configured entryBodyCharLimit to the profile document", async () => {
    const { fake } = await setupExtension({
      limits: { entryBody: 1500 },
      writePolicy: { profile: "auto" },
    });
    const result = await callUpsert(fake, {
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "Configured lower limit fixture",
      content: "x".repeat(1600),
    });
    expect(result?.isError).toBe(true);
    expect(resultText(result)).toContain("1500");
  });
});

function runInput(overrides: Partial<DreamRunInput> = {}): DreamRunInput {
  return {
    projectKey: "project-a",
    projectRoot: "/repo",
    history: [],
    window: [],
    windowIds: new Set(),
    total: 0,
    outsideWindow: 0,
    unreadable: 0,
    libraries: [],
    findings: { duplicates: [], nearDuplicates: [], neverUsed: [], stale: [], overBudget: [] },
    activeDomains: [],
    definedDomains: [],
    candidateSummaries: [],
    checkpoint: {
      version: 1,
      projectKey: "project-a",
      rounds: 0,
      lastScannedIds: [],
      pendingArchive: [],
      updatedAt: "2026-12-17T00:00:00.000Z",
    },
    ...overrides,
  };
}

async function setupDreamEnv(settings: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-profile-dream-"));
  roots.push(root);
  const projectDir = join(root, "project");
  await mkdir(projectDir, { recursive: true });
  const dataDir = join(root, "data");
  const { agentDir, configPath: userConfigPath } = await seedUserConfig(root, {
    dataDir,
    ...settings,
  });
  const projectConfigPath = await seedProjectConfig(projectDir, {});
  const config = loadConfig({ agentDir, cwd: projectDir });
  const layout = new DomainLayout({
    dataDir: config.dataDir,
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
    indexLimit: config.indexCharLimit,
    keyOptions: {},
    activeDomains: config.activeDomains,
    definedDomains: config.domainDefinitions,
  });
  const domainStores = new DomainStores({
    layout,
    globalEntriesDir: join(config.dataDir, "global", "entries"),
    profileEntriesDir: join(config.dataDir, "profile", "entries"),
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
    indexLimit: config.indexCharLimit,
  });
  const reviewStore = new ReviewStore(config.dataDir);
  const changeLog = new ChangeLog(config.dataDir);
  const options = {
    ctx: createFakeContext({ cwd: projectDir }) as never,
    projectKey: "project-a",
    dataDir: config.dataDir,
    reviewStore,
    userConfigPath,
    projectConfigPath,
    domainStores,
    changeLog,
    writePolicy: config.writePolicy,
  };
  const state: DreamToolState = { proposals: createBundleDreamProposalService(options) };
  const { tools } = createDreamToolExtension(state);
  const tool = (name: string) => {
    const found = tools.find((candidate) => candidate.name === name);
    if (found === undefined) throw new Error(`missing tool ${name}`);
    return (args: Record<string, unknown>) =>
      found.execute(args, undefined as never, undefined as never);
  };
  return {
    dataDir,
    profileEntriesDir: join(config.dataDir, "profile", "entries"),
    reviewStore,
    state,
    tool,
    options,
  };
}

describe("profile persona document in dream proposals", () => {
  it("applies a profile document bundle directly without entering the review store", async () => {
    const env = await setupDreamEnv({ writePolicy: { profile: "auto" } });
    env.state.current = runInput();
    const proposeUpsert = env.tool(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert);
    const finish = env.tool(DREAM_PROPOSAL_TOOL_NAMES.finishDream);

    const staged = await proposeUpsert({
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "User persona summary",
      content: personaBody(),
      reason: "User statement in captures",
      bundle: "profile-doc",
      summary: "Update persona document",
    });
    expect(staged.isError).toBeUndefined();
    expect(
      (await env.reviewStore.listProposalBundles("project-a")).filter(
        (bundle) => bundle.status === "pending",
      ),
    ).toHaveLength(0);

    const finished = await finish({ report: "Updated persona document from captures." });
    expect(finished.isError).toBeUndefined();
    expect(resultText(finished)).toContain("Applied directly (profile document)");
    expect(resultText(finished)).toContain("Pending proposal bundles (0)");
    expect(
      (await env.reviewStore.listProposalBundles("project-a")).filter(
        (bundle) => bundle.status === "pending",
      ),
    ).toHaveLength(0);

    const files = (await readdir(env.profileEntriesDir)).filter((file) => file.endsWith(".md"));
    expect(files).toHaveLength(1);
    const entryText = await readFile(join(env.profileEntriesDir, files[0] as string), "utf8");
    expect(entryText).toContain(PROFILE_DOCUMENT_NAME);
    expect(entryText).toContain("核心定位与关注领域");
  });
  it("keeps a profile document bundle pending under writePolicy.profile confirm and applies it on confirmation", async () => {
    const env = await setupDreamEnv({ writePolicy: { profile: "confirm" } });
    env.state.current = runInput();
    const proposeUpsert = env.tool(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert);
    const finish = env.tool(DREAM_PROPOSAL_TOOL_NAMES.finishDream);

    const staged = await proposeUpsert({
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "User persona summary",
      content: personaBody(),
      reason: "User statement in captures",
      bundle: "profile-doc",
      summary: "Update persona document",
    });
    expect(staged.isError).toBeUndefined();

    const finished = await finish({ report: "Updated persona document from captures." });
    expect(finished.isError).toBeUndefined();
    expect(resultText(finished)).not.toContain("Applied directly (profile document)");
    expect(resultText(finished)).toContain("Pending proposal bundles (1)");
    const pending = (await env.reviewStore.listProposalBundles("project-a")).filter(
      (bundle) => bundle.status === "pending",
    );
    expect(pending).toHaveLength(1);
    expect(await profileEntryFiles(env.dataDir)).toHaveLength(0);

    const confirmed = await confirmBundle(env.options, pending[0]?.id as string);
    expect(confirmed.ok).toBe(true);
    const files = await profileEntryFiles(env.dataDir);
    expect(files).toHaveLength(1);
    const entryText = await readFile(join(env.profileEntriesDir, files[0] as string), "utf8");
    expect(entryText).toContain(PROFILE_DOCUMENT_NAME);
    expect(entryText).toContain("核心定位与关注领域");
  });

  it("refuses a profile document bundle under writePolicy.profile off and stages nothing", async () => {
    const env = await setupDreamEnv({ writePolicy: { profile: "off" } });
    env.state.current = runInput();
    const proposeUpsert = env.tool(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert);
    const finish = env.tool(DREAM_PROPOSAL_TOOL_NAMES.finishDream);

    const staged = await proposeUpsert({
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "User persona summary",
      content: personaBody(),
      reason: "User statement in captures",
      bundle: "profile-doc",
      summary: "Update persona document",
    });
    expect(staged.isError).toBeUndefined();

    const finished = await finish({ report: "Updated persona document from captures." });
    expect(finished.isError).toBe(true);
    expect(await profileEntryFiles(env.dataDir)).toHaveLength(0);
    expect(
      (await env.reviewStore.listProposalBundles("project-a")).filter(
        (bundle) => bundle.status === "pending",
      ),
    ).toHaveLength(0);
  });
  it("rejects an oversized profile document proposal while accepting a same-sized non-profile one", async () => {
    const env = await setupDreamEnv();
    env.state.current = runInput();
    const proposeUpsert = env.tool(DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert);

    const refused = await proposeUpsert({
      scope: "profile",
      category: "preference",
      name: PROFILE_DOCUMENT_NAME,
      description: "User persona summary",
      content: "x".repeat(2001),
      reason: "User statement in captures",
      bundle: "too-long-profile",
      summary: "Oversized persona document",
    });
    expect(refused.isError).toBe(true);
    expect(resultText(refused)).toContain("2000");

    const accepted = await proposeUpsert({
      scope: "global",
      category: "convention",
      name: "long global entry",
      description: "Long entry fixture",
      content: "x".repeat(2001),
      reason: "Repeated preference",
      bundle: "long-global",
      summary: "Long global entry",
    });
    expect(accepted.isError).toBeUndefined();
  });
});
