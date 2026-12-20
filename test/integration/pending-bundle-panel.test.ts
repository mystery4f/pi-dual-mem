/**
 * Integration tests for the pending review panel wired to the transactional
 * proposal bundle backend: whole-bundle confirm/reject, live refresh, stale
 * conflict surfacing, config refresh and unreadable bundle files.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type BundleOperationInput, BundleStore } from "../../src/bundle-store.js";
import {
  type BundleTransactionOptions,
  createBundleProposal,
} from "../../src/bundle-transaction.js";
import { ChangeLog } from "../../src/changes.js";
import { loadConfig } from "../../src/config.js";
import { DomainLayout } from "../../src/domain-store.js";
import { DomainStores } from "../../src/domain-stores.js";
import piDualMemExtension from "../../src/index.js";
import { PendingWrites } from "../../src/pending.js";
import { ProvisionalStore } from "../../src/provisional-store.js";
import { ReviewStore, reviewOperationFromBundle } from "../../src/review-store.js";
import { MemoryLockTimeoutError } from "../../src/store.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

const PROJECT_KEY = "bundle-panel-project";

interface PanelHandle {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(): Promise<void>;
  readonly isFinished: boolean;
  readonly resultMessage: string | undefined;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-bundle-panel-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir, configPath: userConfigPath } = await seedUserConfig(root, {
    dataDir,
    project: { key: PROJECT_KEY },
  });
  const config = loadConfig({ agentDir, cwd: root });
  const layout = new DomainLayout({
    dataDir: config.dataDir,
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
    indexLimit: config.indexCharLimit,
    keyOptions: { projectKey: config.projectKey, aliases: config.projectAliases },
    activeDomains: config.activeDomains,
    definedDomains: config.domainDefinitions,
  });
  const domainStores = new DomainStores({
    layout,
    globalEntriesDir: join(config.dataDir, "global", "entries"),
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
    indexLimit: config.indexCharLimit,
  });
  const bundleStore = new BundleStore(config.dataDir);
  const changeLog = new ChangeLog(config.dataDir);
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  const ctx = createFakeContext({ cwd: root, sessionId: "bundle-panel-session" });
  const options: BundleTransactionOptions = {
    ctx: ctx as unknown as ExtensionCommandContext,
    projectKey: PROJECT_KEY,
    dataDir: config.dataDir,
    bundleStore,
    userConfigPath,
    domainStores,
    changeLog,
  };
  return {
    root,
    dataDir,
    agentDir,
    userConfigPath,
    config,
    domainStores,
    bundleStore,
    changeLog,
    fake,
    ctx,
    options,
  };
}

async function createBundle(
  env: Awaited<ReturnType<typeof setup>>,
  summary: string,
  operations: BundleOperationInput[],
): Promise<string> {
  const created = await createBundleProposal(env.options, { summary, operations });
  if (!created.ok) throw new Error(created.message);
  return created.value.id;
}

async function openPending(env: Awaited<ReturnType<typeof setup>>) {
  const command = env.fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  };
  const start = env.ctx.testUi.customComponents.length;
  const running = command.handler("pending", env.ctx as unknown as ExtensionCommandContext);
  await vi.waitFor(() => expect(env.ctx.testUi.customComponents.length).toBeGreaterThan(start), {
    timeout: 5_000,
  });
  const panel = env.ctx.testUi.customComponents[start] as PanelHandle;
  return { panel, running };
}

async function listEntryFiles(dataDir: string): Promise<string[]> {
  const names = await readdir(join(dataDir, "global", "entries")).catch(() => [] as string[]);
  return names.filter((name) => name.endsWith(".md"));
}

describe("pending review bundle panel", () => {
  it("shows a bundle card and confirms the whole bundle through the transaction backend", async () => {
    const env = await setup();
    const id = await createBundle(env, "Add pnpm rule", [
      {
        action: "upsert",
        scope: "global",
        category: "convention",
        name: "pnpm-rule",
        description: "pnpm preference",
        content: "use pnpm",
      },
    ]);
    const { panel, running } = await openPending(env);
    const rendered = panel.render(120).join("\n");
    expect(rendered).toContain("Pending review (1 bundle · 0 pending)");
    expect(rendered).toContain(`[pending] ${id} Add pnpm rule`);
    expect(rendered).toContain("1. upsert global:pnpm-rule · convention");
    expect(rendered).toContain("diff: new content (+1/-0 lines) · baseline absent");
    expect(rendered).toContain("Bundle: ↑↓ move · y confirm · r reject · Enter expand");
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.isFinished).toBe(true), { timeout: 5_000 });
    expect(panel.resultMessage).toContain(`Confirmed bundle ${id}`);
    expect(panel.resultMessage).toContain("applied 1 operation(s)");
    await running;
    const files = await listEntryFiles(env.dataDir);
    expect(files).toHaveLength(1);
    const content = await readFile(join(env.dataDir, "global", "entries", files[0] ?? ""), "utf8");
    expect(content).toContain("use pnpm");
    expect(await env.bundleStore.get(PROJECT_KEY, id)).toBeUndefined();
    expect(env.ctx.testUi.notifications.at(-1)?.message).toBe("No pending writes.");
  });

  it("rejects the whole bundle with r without writing an entry", async () => {
    const env = await setup();
    const id = await createBundle(env, "Reject me", [
      {
        action: "upsert",
        scope: "global",
        category: "convention",
        name: "rejected-rule",
        content: "never written",
      },
    ]);
    const { panel, running } = await openPending(env);
    panel.handleInput("r");
    panel.handleInput("0");
    await vi.waitFor(() => expect(panel.resultMessage).toContain(`Rejected bundle ${id}`), {
      timeout: 5_000,
    });
    expect(panel.render(140).join("\n")).toContain(`[rejected] ${id}`);
    expect(panel.isFinished).toBe(false);
    panel.handleInput("\x1b");
    await running;
    expect(await listEntryFiles(env.dataDir)).toEqual([]);
    expect((await env.bundleStore.get(PROJECT_KEY, id))?.status).toBe("refused");
    expect((await new ReviewStore(env.dataDir).get(PROJECT_KEY, id))?.decision).toMatchObject({
      outcome: "rejected",
      by: "user",
    });
  });

  it("refreshes live while open when a new bundle appears", async () => {
    const env = await setup();
    const { panel, running } = await openPending(env);
    expect(panel.render(120).join("\n")).toContain("No pending writes.");
    const id = await createBundle(env, "Late bundle", [
      {
        action: "upsert",
        scope: "global",
        category: "gotcha",
        name: "late-entry",
        content: "late body",
      },
    ]);
    await vi.waitFor(
      () => expect(panel.render(120).join("\n")).toContain(`[pending] ${id} Late bundle`),
      { timeout: 5_000 },
    );
    expect(panel.render(120).join("\n")).toContain("Pending review (1 bundle · 0 pending)");
    expect(panel.isFinished).toBe(false);
    panel.handleInput("\x1b");
    await running;
  });

  it("surfaces a stale baseline error and keeps the conflicting bundle open", async () => {
    const env = await setup();
    const id = await createBundle(env, "Conflicting bundle", [
      {
        action: "upsert",
        scope: "global",
        category: "convention",
        name: "conflict-entry",
        content: "from bundle",
      },
    ]);
    const upsert = env.fake.tools.get("dual_mem_upsert");
    const direct = await upsert?.execute(
      "direct-write",
      {
        scope: "global",
        category: "convention",
        name: "conflict-entry",
        content: "direct write",
      },
      undefined,
      undefined,
      env.ctx,
    );
    expect(direct?.isError).not.toBe(true);
    const { panel, running } = await openPending(env);
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.resultMessage).toContain("is stale"), {
      timeout: 5_000,
    });
    const rendered = panel.render(140).join("\n");
    expect(rendered).toContain(`[stale] ${id}`);
    expect(rendered).toContain("Nothing was applied");
    expect(rendered).toContain("Result:");
    expect(panel.isFinished).toBe(false);
    const files = await listEntryFiles(env.dataDir);
    expect(files).toHaveLength(1);
    const content = await readFile(join(env.dataDir, "global", "entries", files[0] ?? ""), "utf8");
    expect(content).toContain("direct write");
    expect(content).not.toContain("from bundle");
    panel.handleInput("\x1b");
    await running;
  });

  it("confirms a create_domain bundle and refreshes user and project config", async () => {
    const env = await setup();
    const id = await createBundle(env, "Create bundle domain", [
      { action: "create_domain", name: "bundle-domain", description: "Bundle domain" },
    ]);
    const { panel, running } = await openPending(env);
    expect(panel.render(120).join("\n")).toContain("create_domain bundle-domain");
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.isFinished).toBe(true), { timeout: 5_000 });
    expect(panel.resultMessage).toContain(`Confirmed bundle ${id}`);
    expect(panel.resultMessage).toContain("config updated");
    expect(panel.resultMessage).not.toContain("Live refresh failed");
    await running;
    const userConfig = JSON.parse(await readFile(env.userConfigPath, "utf8")) as {
      domains?: { definitions?: Record<string, string> };
    };
    expect(userConfig.domains?.definitions?.["bundle-domain"]).toBe("Bundle domain");
    const projectConfig = JSON.parse(
      await readFile(join(env.root, ".pi", "pi-dual-mem.json"), "utf8"),
    ) as { domains?: { active?: string[] } };
    expect(projectConfig.domains?.active).toContain("bundle-domain");
  });

  it("clears stale bundle entries when a reload fails", async () => {
    const env = await setup();
    const id = await createBundle(env, "Reload failure", [
      {
        action: "upsert",
        scope: "global",
        category: "convention",
        name: "reload-rule",
        description: "reload preference",
        content: "reload body",
      },
    ]);
    const { panel, running } = await openPending(env);
    expect(panel.render(120).join("\n")).toContain(`[pending] ${id}`);
    const bundle = await env.bundleStore.get(PROJECT_KEY, id);
    if (bundle === undefined) throw new Error("missing proposal bundle");
    const throwing = { ...bundle };
    const throwingOther = { ...bundle, id: `${id}-other` };
    for (const bad of [throwing, throwingOther]) {
      Object.defineProperty(bad, "createdAt", {
        enumerable: true,
        get() {
          throw new Error("reload boom");
        },
      });
    }
    const spy = vi
      .spyOn(BundleStore.prototype, "listActiveDetailed")
      .mockResolvedValueOnce({ bundles: [throwing, throwingOther], invalid: [] });
    try {
      await panel.refresh();
      const text = panel.render(140).join("\n");
      expect(text).toContain("reload boom");
      expect(text).not.toContain(id);
    } finally {
      spy.mockRestore();
      panel.handleInput("\x1b");
      await running;
    }
  });

  it("surfaces unreadable active bundle files and blocks confirmation", async () => {
    const env = await setup();
    await mkdir(env.bundleStore.activeDir(PROJECT_KEY), { recursive: true });
    await writeFile(
      join(env.bundleStore.activeDir(PROJECT_KEY), "bundle-broken.json"),
      "{bad json",
      "utf8",
    );
    const { panel, running } = await openPending(env);
    const rendered = panel.render(140).join("\n");
    expect(rendered).toContain("[invalid] bundle-broken");
    expect(rendered).toContain("bundle-broken.json");
    panel.handleInput("y");
    await flush();
    expect(panel.resultMessage).toContain(
      "Bundle bundle-broken is invalid and cannot be confirmed",
    );
    panel.handleInput("\x1b");
    await running;
  });

  it("fails closed when confirming a canonical-only review item without an executable pending write", async () => {
    const env = await setup();
    const store = new ReviewStore(env.dataDir);
    const saved = await store.savePending(PROJECT_KEY, {
      schema: 2,
      id: "canonical-confirm",
      projectKey: PROJECT_KEY,
      kind: "single",
      revision: "r1",
      signature: "sig-canonical-confirm",
      title: "Canonical rule",
      summary: "Canonical rule",
      source: { kind: "dream" },
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:00:00.000Z",
      operations: [
        reviewOperationFromBundle({
          action: "upsert",
          scope: "global",
          category: "convention",
          name: "canonical-rule",
          description: "desc",
          content: "body",
          baseline: "absent",
        }),
      ],
      status: "pending",
    });
    expect(saved.ok).toBe(true);
    const { panel, running } = await openPending(env);
    const rendered = panel.render(120).join("\n");
    expect(rendered).toContain("[pending] canonical-confirm upsert global:canonical-rule");
    panel.handleInput("y");
    await vi.waitFor(
      () =>
        expect(panel.resultMessage).toContain(
          "has no active pending write to apply; nothing was changed.",
        ),
      { timeout: 5_000 },
    );
    expect(panel.isFinished).toBe(false);
    expect(panel.render(120).join("\n")).toContain("[error] canonical-confirm");
    expect(await listEntryFiles(env.dataDir)).toEqual([]);
    const stored = await store.get(PROJECT_KEY, "canonical-confirm");
    expect(stored?.status).toBe("pending");
    expect(stored?.decision).toBeUndefined();
    panel.handleInput("\x1b");
    await running;
  });

  it("confirms a shared provisional candidate through the pending write path and writes the entry", async () => {
    const env = await setup();
    const provisionalStore = new ProvisionalStore(env.dataDir);
    const candidate = await provisionalStore.save(PROJECT_KEY, {
      action: "upsert",
      scope: "global",
      category: "convention",
      name: "confirmed-single",
      description: "confirmed single description",
      content: "confirmed single body",
      reason: "test",
    });
    const { panel, running } = await openPending(env);
    expect(panel.render(120).join("\n")).toContain(candidate.id);
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.isFinished).toBe(true), { timeout: 5_000 });
    await running;
    const files = await listEntryFiles(env.dataDir);
    expect(files).toHaveLength(1);
    const content = await readFile(join(env.dataDir, "global", "entries", files[0] ?? ""), "utf8");
    expect(content).toContain("confirmed single body");
    const stored = await new ReviewStore(env.dataDir).get(PROJECT_KEY, candidate.id);
    expect(stored?.status).toBe("applied");
    expect(stored?.decision).toMatchObject({ outcome: "confirmed", by: "user" });
  });

  it("rejects canonical-only review items with a reason and renders the history decision", async () => {
    const env = await setup();
    const store = new ReviewStore(env.dataDir);
    const saved = await store.savePending(PROJECT_KEY, {
      schema: 2,
      id: "canonical-reject",
      projectKey: PROJECT_KEY,
      kind: "single",
      revision: "r1",
      signature: "sig-canonical-reject",
      title: "Rejected rule",
      summary: "Rejected rule",
      source: { kind: "dream" },
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:00:00.000Z",
      operations: [
        reviewOperationFromBundle({
          action: "upsert",
          scope: "global",
          category: "convention",
          name: "rejected-rule",
          description: "desc",
          content: "body",
          baseline: "absent",
        }),
      ],
      status: "pending",
    });
    expect(saved.ok).toBe(true);
    const first = await openPending(env);
    first.panel.handleInput("r");
    first.panel.handleInput("1");
    for (const character of "already covered") first.panel.handleInput(character);
    first.panel.handleInput("\r");
    await vi.waitFor(
      () => expect(first.panel.resultMessage).toContain("Rejected review item canonical-reject"),
      { timeout: 5_000 },
    );
    expect(first.panel.isFinished).toBe(false);
    first.panel.handleInput("\x1b");
    await first.running;
    expect((await store.get(PROJECT_KEY, "canonical-reject"))?.decision).toMatchObject({
      outcome: "rejected",
      by: "user",
      code: "duplicate",
      note: "already covered",
    });

    const second = await openPending(env);
    const historyView = second.panel.render(120).join("\n");
    expect(historyView).toContain("[rejected] canonical-reject");
    second.panel.handleInput("\r");
    let expanded = second.panel.render(120).join("\n");
    for (let attempt = 0; attempt < 4 && !expanded.includes("decision:"); attempt += 1) {
      second.panel.handleInput("\x1b[6~");
      expanded = second.panel.render(120).join("\n");
    }
    expect(expanded).toContain("decision:");
    expect(expanded).toContain("rejected");
    expect(expanded).toContain("duplicate");
    expect(expanded).toContain("already covered");
    second.panel.handleInput("\x1b");
    await second.running;
  });
  it("keeps a pending write queued when the review lock times out and confirms on retry", async () => {
    const env = await setup();
    const provisionalStore = new ProvisionalStore(env.dataDir);
    const candidate = await provisionalStore.save(PROJECT_KEY, {
      action: "upsert",
      scope: "global",
      category: "convention",
      name: "lock-timeout-confirm",
      description: "lock timeout confirm",
      content: "confirmed after lock timeout",
      reason: "test",
    });
    const { panel, running } = await openPending(env);
    const spy = vi
      .spyOn(ReviewStore.prototype, "withProjectLock")
      .mockRejectedValueOnce(new MemoryLockTimeoutError(join(env.dataDir, "reviews.lock")));
    try {
      panel.handleInput("y");
      await vi.waitFor(
        () =>
          expect(panel.resultMessage).toContain(
            "could not acquire the review lock; nothing was changed.",
          ),
        { timeout: 5_000 },
      );
      expect(panel.render(120).join("\n")).toContain(candidate.id);
    } finally {
      spy.mockRestore();
    }
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.isFinished).toBe(true), { timeout: 5_000 });
    await running;
    const files = await listEntryFiles(env.dataDir);
    expect(files).toHaveLength(1);
    const content = await readFile(join(env.dataDir, "global", "entries", files[0] ?? ""), "utf8");
    expect(content).toContain("confirmed after lock timeout");
  });

  it("keeps a pending write queued when the reject lock times out and rejects on retry", async () => {
    const env = await setup();
    const provisionalStore = new ProvisionalStore(env.dataDir);
    const candidate = await provisionalStore.save(PROJECT_KEY, {
      action: "upsert",
      scope: "global",
      category: "convention",
      name: "lock-timeout-reject",
      description: "lock timeout reject",
      content: "rejected after lock timeout",
      reason: "test",
    });
    const { panel, running } = await openPending(env);
    const spy = vi
      .spyOn(ReviewStore.prototype, "withProjectLock")
      .mockRejectedValueOnce(new MemoryLockTimeoutError(join(env.dataDir, "reviews.lock")));
    try {
      panel.handleInput("r");
      panel.handleInput("0");
      await vi.waitFor(
        () =>
          expect(panel.resultMessage).toContain(
            "could not acquire the review lock; nothing was changed.",
          ),
        { timeout: 5_000 },
      );
      expect(panel.render(120).join("\n")).toContain(candidate.id);
    } finally {
      spy.mockRestore();
    }
    panel.handleInput("r");
    panel.handleInput("0");
    await vi.waitFor(
      () => expect(panel.resultMessage).toContain(`Rejected pending write ${candidate.id}`),
      { timeout: 5_000 },
    );
    expect(panel.isFinished).toBe(false);
    panel.handleInput("\x1b");
    await running;
    expect((await provisionalStore.get(PROJECT_KEY, candidate.id))?.status).toBe("refused");
    expect(
      (await new ReviewStore(env.dataDir).get(PROJECT_KEY, candidate.id))?.decision,
    ).toMatchObject({
      outcome: "rejected",
      by: "user",
    });
  });
  it("marks a same-id legacy provisional candidate refused when rejecting a canonical-only item", async () => {
    const env = await setup();
    const provisionalStore = new ProvisionalStore(env.dataDir);
    const candidate = await provisionalStore.save(PROJECT_KEY, {
      action: "upsert",
      scope: "global",
      category: "convention",
      name: "legacy-refusal",
      description: "legacy refusal",
      content: "legacy refusal body",
      reason: "test",
    });
    const reviewStore = new ReviewStore(env.dataDir);
    await reviewStore.listDetailed(PROJECT_KEY);
    const readActiveSpy = vi
      .spyOn(ProvisionalStore.prototype, "readActive")
      .mockResolvedValue({ ok: true, candidates: [] });
    let opened: Awaited<ReturnType<typeof openPending>>;
    try {
      opened = await openPending(env);
    } finally {
      readActiveSpy.mockRestore();
    }
    const { panel, running } = opened;
    expect(panel.render(120).join("\n")).toContain(`[pending] ${candidate.id}`);
    panel.handleInput("r");
    panel.handleInput("0");
    await vi.waitFor(
      () => expect(panel.resultMessage).toContain(`Rejected review item ${candidate.id}`),
      { timeout: 5_000 },
    );
    expect(panel.isFinished).toBe(false);
    panel.handleInput("\x1b");
    await running;
    expect((await provisionalStore.get(PROJECT_KEY, candidate.id))?.status).toBe("refused");
    expect((await reviewStore.get(PROJECT_KEY, candidate.id))?.decision).toMatchObject({
      outcome: "rejected",
      by: "user",
    });
  });

  it("serializes a concurrent listDetailed behind rejectReviewItem so the user rejection is preserved", async () => {
    const env = await setup();
    const provisionalStore = new ProvisionalStore(env.dataDir);
    const candidate = await provisionalStore.save(PROJECT_KEY, {
      action: "upsert",
      scope: "global",
      category: "convention",
      name: "reject-race",
      description: "reject race",
      content: "reject race body",
      reason: "test",
    });
    const reviewStore = new ReviewStore(env.dataDir);
    await reviewStore.listDetailed(PROJECT_KEY);
    const readActiveSpy = vi
      .spyOn(ProvisionalStore.prototype, "readActive")
      .mockResolvedValue({ ok: true, candidates: [] });
    let opened: Awaited<ReturnType<typeof openPending>>;
    try {
      opened = await openPending(env);
    } finally {
      readActiveSpy.mockRestore();
    }
    const { panel, running } = opened;
    expect(panel.render(120).join("\n")).toContain(`[pending] ${candidate.id}`);

    let releaseListing: () => void = () => undefined;
    const listingGate = new Promise<void>((resolve) => {
      releaseListing = resolve;
    });
    const listing = (async () => {
      await listingGate;
      return new ReviewStore(env.dataDir).listDetailed(PROJECT_KEY);
    })();
    const originalRecordDecision = ReviewStore.prototype.recordDecision;
    const recordSpy = vi
      .spyOn(ReviewStore.prototype, "recordDecision")
      .mockImplementationOnce(async function (
        this: ReviewStore,
        ...args: Parameters<ReviewStore["recordDecision"]>
      ) {
        releaseListing();
        await new Promise((resolve) => setTimeout(resolve, 30));
        return originalRecordDecision.apply(this, args);
      });
    try {
      panel.handleInput("r");
      panel.handleInput("1");
      for (const character of "race note") panel.handleInput(character);
      panel.handleInput("\r");
      await vi.waitFor(
        () => expect(panel.resultMessage).toContain(`Rejected review item ${candidate.id}`),
        { timeout: 5_000 },
      );
    } finally {
      recordSpy.mockRestore();
    }
    panel.handleInput("\x1b");
    await running;
    const listed = await listing;
    const item = [...listed.pending, ...listed.history].find((entry) => entry.id === candidate.id);
    expect(item?.decision).toMatchObject({
      outcome: "rejected",
      by: "user",
      code: "duplicate",
      note: "race note",
    });
    expect((await provisionalStore.get(PROJECT_KEY, candidate.id))?.status).toBe("refused");
  });

  it("reports unexpected confirm run failures as pending write failures instead of lock failures", async () => {
    const env = await setup();
    const provisionalStore = new ProvisionalStore(env.dataDir);
    const candidate = await provisionalStore.save(PROJECT_KEY, {
      action: "upsert",
      scope: "global",
      category: "convention",
      name: "run-failure-confirm",
      description: "run failure confirm",
      content: "confirmed after run failure",
      reason: "test",
    });
    const { panel, running } = await openPending(env);
    const spy = vi.spyOn(PendingWrites.prototype, "take").mockImplementationOnce(() => {
      throw new Error("unexpected take failure");
    });
    try {
      panel.handleInput("y");
      await vi.waitFor(
        () =>
          expect(panel.resultMessage).toContain(
            `Pending write ${candidate.id} failed: unexpected take failure`,
          ),
        { timeout: 5_000 },
      );
      expect(panel.resultMessage).not.toContain("could not acquire the review lock");
      expect(panel.render(120).join("\n")).toContain(candidate.id);
    } finally {
      spy.mockRestore();
    }
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.isFinished).toBe(true), { timeout: 5_000 });
    await running;
    expect(await listEntryFiles(env.dataDir)).toHaveLength(1);
  });

  it("reports unexpected reject run failures as pending write failures instead of lock failures", async () => {
    const env = await setup();
    const provisionalStore = new ProvisionalStore(env.dataDir);
    const candidate = await provisionalStore.save(PROJECT_KEY, {
      action: "upsert",
      scope: "global",
      category: "convention",
      name: "run-failure-reject",
      description: "run failure reject",
      content: "rejected after run failure",
      reason: "test",
    });
    const { panel, running } = await openPending(env);
    const spy = vi.spyOn(PendingWrites.prototype, "reject").mockImplementationOnce(() => {
      throw new Error("unexpected reject failure");
    });
    try {
      panel.handleInput("r");
      panel.handleInput("0");
      await vi.waitFor(
        () =>
          expect(panel.resultMessage).toContain(
            `Pending write ${candidate.id} failed: unexpected reject failure`,
          ),
        { timeout: 5_000 },
      );
      expect(panel.resultMessage).not.toContain("could not acquire the review lock");
      expect(panel.render(120).join("\n")).toContain(candidate.id);
    } finally {
      spy.mockRestore();
    }
    panel.handleInput("r");
    panel.handleInput("0");
    await vi.waitFor(
      () => expect(panel.resultMessage).toContain(`Rejected pending write ${candidate.id}`),
      { timeout: 5_000 },
    );
    panel.handleInput("\x1b");
    await running;
    expect((await provisionalStore.get(PROJECT_KEY, candidate.id))?.status).toBe("refused");
  });
});
