/**
 * Transactional proposal bundles: baselines, whole-bundle confirm/reject,
 * atomic config+entry application, rollback and journal recovery.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type BundleJournal,
  type BundleOperationInput,
  BundleStore,
} from "../../src/bundle-store.js";
import {
  type BundleTransactionOptions,
  confirmBundle,
  createBundleProposal,
  recoverBundleTransactions,
  rejectBundle,
} from "../../src/bundle-transaction.js";
import { ChangeLog } from "../../src/changes.js";
import { loadConfig } from "../../src/config.js";
import { DomainLayout } from "../../src/domain-store.js";
import { DomainStores } from "../../src/domain-stores.js";
import { EntryStore } from "../../src/entry-store.js";
import { seedProjectConfig, seedUserConfig } from "../support/config.js";
import { createFakeContext } from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

interface SetupOptions {
  readonly user?: Record<string, unknown>;
  readonly project?: Record<string, unknown> | null;
}

async function setup(extra: SetupOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-bundle-tx-"));
  roots.push(root);
  const projectDir = join(root, "project");
  await mkdir(projectDir, { recursive: true });
  const dataDir = join(root, "data");
  const { agentDir, configPath: userConfigPath } = await seedUserConfig(root, {
    dataDir,
    ...(extra.user ?? {}),
  });
  let projectConfigPath = join(projectDir, ".pi", "pi-dual-mem.json");
  if (extra.project !== undefined && extra.project !== null) {
    projectConfigPath = await seedProjectConfig(projectDir, extra.project);
  }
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
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
    indexLimit: config.indexCharLimit,
  });
  const bundleStore = new BundleStore(config.dataDir);
  const changeLog = new ChangeLog(config.dataDir);
  const projectKey = "project-a";
  const options: BundleTransactionOptions = {
    ctx: createFakeContext({ cwd: projectDir }) as unknown as BundleTransactionOptions["ctx"],
    projectKey,
    dataDir: config.dataDir,
    bundleStore,
    userConfigPath,
    projectConfigPath,
    domainStores,
    changeLog,
  };
  const selfStore = (await domainStores.resolve(options.ctx, "self")).ok
    ? (
        (await domainStores.resolve(options.ctx, "self")) as {
          ok: true;
          value: { store: EntryStore };
        }
      ).value.store
    : undefined;
  if (selfStore === undefined) throw new Error("self store did not resolve");
  const globalStore = (await domainStores.resolve(options.ctx, "global")) as {
    ok: true;
    value: { store: EntryStore };
  };
  return {
    root,
    projectDir,
    dataDir,
    agentDir,
    userConfigPath,
    projectConfigPath,
    config,
    layout,
    domainStores,
    bundleStore,
    changeLog,
    projectKey,
    options,
    selfStore,
    globalStore: globalStore.value.store,
  };
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

describe("bundle transactions", () => {
  it("creates a pending bundle with execution order and baseline fingerprints", async () => {
    const env = await setup();
    await env.selfStore.upsert({ name: "old", type: "convention", body: "old body" });
    const input: BundleOperationInput[] = [
      {
        action: "upsert",
        scope: "global",
        category: "gotcha",
        name: "fresh",
        content: "fresh body",
      },
      {
        action: "upsert",
        scope: "domain",
        category: "convention",
        name: "moved",
        content: "old body",
      },
      { action: "delete", scope: "domain", name: "old" },
    ];
    const created = await createBundleProposal(env.options, {
      summary: "Move one entry",
      reason: "consolidate",
      operations: input,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.status).toBe("pending");
    expect(created.value.source).toBe("dream");
    expect(created.value.operations.map((operation) => operation.action)).toEqual([
      "delete",
      "upsert",
      "upsert",
    ]);
    const deleteOperation = created.value.operations[0];
    const upsertOperation = created.value.operations[2];
    expect(deleteOperation?.baseline).toMatch(/^[0-9a-f]{64}$/);
    expect(upsertOperation?.baseline).toBe("absent");
    expect(created.value.id).toMatch(/^bundle-[0-9a-f]{8}$/);
    expect(await env.bundleStore.get(env.projectKey, created.value.id)).toEqual(created.value);
    expect((await env.bundleStore.listPending(env.projectKey)).map((bundle) => bundle.id)).toEqual([
      created.value.id,
    ]);
  });

  it("confirms every operation, records change history and archives the bundle", async () => {
    const env = await setup();
    const seeded = await env.selfStore.upsert({
      name: "old",
      type: "convention",
      body: "old body",
      description: "old",
    });
    expect(seeded.ok).toBe(true);
    const created = await createBundleProposal(env.options, {
      summary: "Apply a group",
      operations: [
        {
          action: "upsert",
          scope: "domain",
          category: "convention",
          name: "alpha",
          description: "alpha desc",
          content: "alpha body",
        },
        {
          action: "upsert",
          scope: "global",
          category: "gotcha",
          name: "beta",
          content: "beta body",
        },
        { action: "delete", scope: "domain", name: "old" },
        {
          action: "upsert",
          scope: "domain",
          category: "convention",
          name: "moved",
          content: "moved body",
        },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const confirmed = await confirmBundle(env.options, created.value.id);
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(confirmed.value.applied.map((entry) => entry.result)).toEqual([
      "deleted",
      "added",
      "added",
      "added",
    ]);
    expect(confirmed.value.changeCount).toBe(4);
    expect(confirmed.value.configChanged).toBe(false);
    expect(confirmed.value.archived).toBe(true);

    const selfEntries = (await env.selfStore.read()).entries.map((entry) => entry.name);
    expect(selfEntries.sort()).toEqual(["alpha", "moved"]);
    expect((await env.globalStore.read()).entries.map((entry) => entry.name)).toEqual(["beta"]);
    const records = await env.changeLog.read();
    expect(records).toHaveLength(4);
    expect(records[0]).toMatchObject({
      operation: "delete",
      name: "old",
      oldContent: "old body",
      newContent: null,
    });
    expect(records[3]).toMatchObject({
      operation: "upsert",
      name: "moved",
      oldContent: null,
      newContent: "moved body",
    });
    expect(await env.bundleStore.get(env.projectKey, created.value.id)).toBeUndefined();
    expect(await exists(env.bundleStore.archivePath(env.projectKey, created.value.id))).toBe(true);
    expect(await env.bundleStore.listJournalPaths(env.projectKey)).toEqual([]);
  });

  it("creates and activates a shared domain with its entries atomically", async () => {
    const env = await setup({
      user: { domains: { definitions: { work: "work domain" } } },
      project: { domains: { active: ["work"] } },
    });
    const onConfigChanged = vi.fn();
    const options: BundleTransactionOptions = { ...env.options, onConfigChanged };
    const created = await createBundleProposal(options, {
      summary: "Add fresh domain",
      operations: [
        {
          action: "upsert",
          scope: "domain",
          domain: "fresh",
          category: "convention",
          name: "fresh-entry",
          content: "fresh body",
        },
        { action: "create_domain", name: "fresh", description: "Fresh domain" },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.operations.map((operation) => operation.action)).toEqual([
      "create_domain",
      "upsert",
    ]);
    const createOperation = created.value.operations[0];
    expect(createOperation?.baseline).toMatch(/^[0-9a-f]{64}$/);
    expect(created.value.operations[1]?.baseline).toBe("absent");

    const confirmed = await confirmBundle(options, created.value.id);
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(confirmed.value.configChanged).toBe(true);
    expect(confirmed.value.applied[0]).toMatchObject({
      action: "create_domain",
      target: "fresh",
      result: "created",
    });
    expect(onConfigChanged).toHaveBeenCalledTimes(1);

    const userConfig = JSON.parse(await readFile(env.userConfigPath, "utf8")) as {
      domains: { definitions: Record<string, string> };
    };
    expect(userConfig.domains.definitions).toEqual({
      work: "work domain",
      fresh: "Fresh domain",
    });
    const projectConfig = JSON.parse(await readFile(env.projectConfigPath, "utf8")) as {
      domains: { active: string[] };
    };
    expect(projectConfig.domains.active).toEqual(["work", "fresh"]);
    expect(await exists(`${env.userConfigPath}.bak`)).toBe(true);
    expect(await exists(`${env.projectConfigPath}.bak`)).toBe(true);

    const freshEntries = await env.layout.sharedStore("fresh").read();
    expect(freshEntries.entries.map((entry) => entry.name)).toEqual(["fresh-entry"]);
    const records = await env.changeLog.read();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      scope: "domain",
      domain: "fresh",
      operation: "upsert",
      name: "fresh-entry",
      storePath: join(env.dataDir, "domains", "shared", "fresh", "entries"),
    });
  });

  it("writes a project activation file when none exists yet", async () => {
    const env = await setup();
    const created = await createBundleProposal(env.options, {
      summary: "Create solo domain",
      operations: [{ action: "create_domain", name: "solo", description: "Solo domain" }],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(await exists(env.projectConfigPath)).toBe(false);
    const confirmed = await confirmBundle(env.options, created.value.id);
    expect(confirmed.ok).toBe(true);
    const projectConfig = JSON.parse(await readFile(env.projectConfigPath, "utf8")) as {
      domains: { active: string[] };
    };
    expect(projectConfig.domains.active).toEqual(["solo"]);
    const userConfig = JSON.parse(await readFile(env.userConfigPath, "utf8")) as {
      domains: { definitions: Record<string, string> };
    };
    expect(userConfig.domains.definitions).toEqual({ solo: "Solo domain" });
  });

  it("updates an existing shared-domain description", async () => {
    const env = await setup({
      user: { domains: { definitions: { work: "work domain" } } },
      project: { domains: { active: ["work"] } },
    });
    const created = await createBundleProposal(env.options, {
      summary: "Clarify work domain",
      operations: [{ action: "update_domain", name: "work", description: "Updated work" }],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const confirmed = await confirmBundle(env.options, created.value.id);
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(confirmed.value.applied[0]).toMatchObject({
      action: "update_domain",
      target: "work",
      result: "updated",
    });
    const userConfig = JSON.parse(await readFile(env.userConfigPath, "utf8")) as {
      domains: { definitions: Record<string, string> };
    };
    expect(userConfig.domains.definitions.work).toBe("Updated work");
    const projectConfig = JSON.parse(await readFile(env.projectConfigPath, "utf8")) as {
      domains: { active: string[] };
    };
    expect(projectConfig.domains.active).toEqual(["work"]);
  });

  it("refuses stale baselines with an actionable error and leaves memory untouched", async () => {
    const env = await setup();
    await env.selfStore.upsert({ name: "target", type: "convention", body: "first" });
    const created = await createBundleProposal(env.options, {
      summary: "Replace target",
      operations: [
        {
          action: "upsert",
          scope: "domain",
          category: "convention",
          name: "target",
          content: "second",
        },
        {
          action: "upsert",
          scope: "global",
          category: "gotcha",
          name: "other",
          content: "other body",
        },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    await env.selfStore.upsert({ name: "target", type: "convention", body: "external edit" });

    const confirmed = await confirmBundle(env.options, created.value.id);
    expect(confirmed.ok).toBe(false);
    if (confirmed.ok) return;
    expect(confirmed.code).toBe("E_STALE");
    expect(confirmed.message).toContain("Operation #1 upsert self:target");
    expect(confirmed.message).toContain("baseline");
    expect(confirmed.message).toContain("Regenerate");
    expect((await env.selfStore.read()).entries[0]?.body).toBe("external edit");
    expect((await env.globalStore.read()).entries).toEqual([]);
    expect(await env.changeLog.read()).toEqual([]);
    expect(await env.bundleStore.listJournalPaths(env.projectKey)).toEqual([]);
    expect((await env.bundleStore.get(env.projectKey, created.value.id))?.status).toBe("pending");
  });

  it("validates conflicts and invalid operations before saving", async () => {
    const env = await setup();
    const missingDelete = await createBundleProposal(env.options, {
      summary: "Delete missing",
      operations: [{ action: "delete", scope: "domain", name: "missing" }],
    });
    expect(missingDelete.ok).toBe(false);
    if (!missingDelete.ok) expect(missingDelete.code).toBe("E_CONFLICT");

    const unknownDomain = await createBundleProposal(env.options, {
      summary: "Unknown domain",
      operations: [
        {
          action: "upsert",
          scope: "domain",
          domain: "ghost",
          category: "convention",
          name: "x",
          content: "body",
        },
      ],
    });
    expect(unknownDomain.ok).toBe(false);
    if (!unknownDomain.ok) {
      expect(unknownDomain.code).toBe("E_INVALID");
      expect(unknownDomain.message).toContain("Unknown domain");
    }

    const duplicateDomain = await createBundleProposal(env.options, {
      summary: "Create first",
      operations: [{ action: "create_domain", name: "ghost", description: "First" }],
    });
    expect(duplicateDomain.ok).toBe(true);
    if (!duplicateDomain.ok) return;
    await confirmBundle(env.options, duplicateDomain.value.id);
    const again = await createBundleProposal(env.options, {
      summary: "Create again",
      operations: [{ action: "create_domain", name: "ghost", description: "Again" }],
    });
    expect(again.ok).toBe(false);
    if (!again.ok) {
      expect(again.code).toBe("E_CONFLICT");
      expect(again.message).toContain("already defined or active");
    }
  });

  it("rejects the whole bundle and refuses repeat confirms or rejects", async () => {
    const env = await setup();
    const created = await createBundleProposal(env.options, {
      summary: "Reject me",
      operations: [
        { action: "upsert", scope: "domain", category: "convention", name: "x", content: "body" },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const rejected = await rejectBundle(env.options, created.value.id);
    expect(rejected.ok).toBe(true);
    if (!rejected.ok) return;
    expect(rejected.value.status).toBe("refused");
    expect((await env.bundleStore.listPending(env.projectKey)).length).toBe(0);
    expect((await env.bundleStore.listActive(env.projectKey))[0]?.status).toBe("refused");

    const rejectedAgain = await rejectBundle(env.options, created.value.id);
    expect(rejectedAgain.ok).toBe(false);
    if (!rejectedAgain.ok) expect(rejectedAgain.code).toBe("E_STALE");
    const confirmed = await confirmBundle(env.options, created.value.id);
    expect(confirmed.ok).toBe(false);
    if (!confirmed.ok) expect(confirmed.code).toBe("E_STALE");
    const missing = await confirmBundle(env.options, "bundle-missing");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("E_NO_BUNDLE");
    const missingReject = await rejectBundle(env.options, "bundle-missing");
    expect(missingReject.ok).toBe(false);
    if (!missingReject.ok) expect(missingReject.code).toBe("E_NO_BUNDLE");
  });

  it("fails preflight when the bundle would exceed the index budget", async () => {
    const env = await setup({ user: { limits: { index: 10 } } });
    const created = await createBundleProposal(env.options, {
      summary: "Too big",
      operations: [
        {
          action: "upsert",
          scope: "domain",
          category: "convention",
          name: "long-name",
          content: "body",
        },
      ],
    });
    expect(created.ok).toBe(false);
    if (created.ok) return;
    expect(created.code).toBe("E_CAPACITY");
    expect(created.message).toContain("budget");
    expect(await env.bundleStore.listActive(env.projectKey)).toEqual([]);
    expect((await env.selfStore.read()).entries).toEqual([]);
  });

  it("rolls back applied operations when a later operation fails", async () => {
    const env = await setup();
    const created = await createBundleProposal(env.options, {
      summary: "Fails on second write",
      operations: [
        {
          action: "upsert",
          scope: "domain",
          category: "convention",
          name: "one",
          content: "one body",
        },
        {
          action: "upsert",
          scope: "domain",
          category: "convention",
          name: "two",
          content: "two body",
        },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const original = EntryStore.prototype.upsertUnlocked;
    let calls = 0;
    vi.spyOn(EntryStore.prototype, "upsertUnlocked").mockImplementation(function (
      this: EntryStore,
      input,
      upsertOptions,
    ) {
      calls += 1;
      if (calls === 2) return Promise.reject(new Error("simulated write failure"));
      return original.call(this, input, upsertOptions);
    });

    const confirmed = await confirmBundle(env.options, created.value.id);
    expect(confirmed.ok).toBe(false);
    if (confirmed.ok) return;
    expect(confirmed.code).toBe("E_MEMORY_UNAVAILABLE");
    expect(confirmed.message).toContain("Operation #2 upsert self:two");
    expect(confirmed.message).toContain("rolled back");
    expect((await env.selfStore.read()).entries).toEqual([]);
    expect(await env.changeLog.read()).toEqual([]);
    expect(await env.bundleStore.listJournalPaths(env.projectKey)).toEqual([]);
    expect((await env.bundleStore.get(env.projectKey, created.value.id))?.status).toBe("pending");
  });

  it("rolls back configuration changes when entry application fails", async () => {
    const env = await setup();
    const originalUserConfig = await readFile(env.userConfigPath, "utf8");
    const created = await createBundleProposal(env.options, {
      summary: "Domain then failing entry",
      operations: [
        { action: "create_domain", name: "fresh", description: "Fresh domain" },
        {
          action: "upsert",
          scope: "domain",
          domain: "fresh",
          category: "convention",
          name: "entry",
          content: "body",
        },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    vi.spyOn(EntryStore.prototype, "upsertUnlocked").mockRejectedValue(new Error("disk full"));

    const confirmed = await confirmBundle(env.options, created.value.id);
    expect(confirmed.ok).toBe(false);
    if (confirmed.ok) return;
    expect(confirmed.code).toBe("E_MEMORY_UNAVAILABLE");
    expect(confirmed.message).toContain("rolled back");
    expect(await readFile(env.userConfigPath, "utf8")).toBe(originalUserConfig);
    expect(await exists(`${env.userConfigPath}.bak`)).toBe(false);
    expect(await exists(env.projectConfigPath)).toBe(false);
    expect(await env.bundleStore.listJournalPaths(env.projectKey)).toEqual([]);
    expect((await env.bundleStore.get(env.projectKey, created.value.id))?.status).toBe("pending");
    expect((await env.layout.sharedStore("fresh").read()).entries).toEqual([]);
  });

  it("recovers prepared journals by rolling back and committed journals by finalizing", async () => {
    const env = await setup();
    const statePath = join(env.root, "state.txt");
    await writeFile(statePath, "original\n", "utf8");
    const preparedJournal: BundleJournal = {
      version: 1,
      transactionId: "tx-prepared",
      bundleId: "bundle-prepared",
      projectKey: env.projectKey,
      state: "prepared",
      startedAt: new Date().toISOString(),
      snapshots: [{ kind: "file", path: statePath, existed: true, content: "original\n" }],
    };
    await env.bundleStore.writeJournal(preparedJournal);
    await writeFile(statePath, "changed\n", "utf8");

    const recovered = await recoverBundleTransactions({
      projectKey: env.projectKey,
      bundleStore: env.bundleStore,
    });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.value.actions).toHaveLength(1);
    expect(recovered.value.actions[0]).toMatchObject({
      transactionId: "tx-prepared",
      state: "prepared",
      resolution: "rolled-back",
    });
    expect(await readFile(statePath, "utf8")).toBe("original\n");
    expect(await env.bundleStore.listJournalPaths(env.projectKey)).toEqual([]);

    const created = await createBundleProposal(env.options, {
      summary: "Committed bundle",
      operations: [
        { action: "upsert", scope: "domain", category: "convention", name: "x", content: "body" },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const committedJournal: BundleJournal = {
      version: 1,
      transactionId: "tx-committed",
      bundleId: created.value.id,
      projectKey: env.projectKey,
      state: "committed",
      startedAt: new Date().toISOString(),
      snapshots: [],
    };
    await env.bundleStore.writeJournal(committedJournal);
    const finalized = await recoverBundleTransactions({
      projectKey: env.projectKey,
      bundleStore: env.bundleStore,
    });
    expect(finalized.ok).toBe(true);
    if (!finalized.ok) return;
    expect(finalized.value.actions[0]).toMatchObject({
      transactionId: "tx-committed",
      state: "committed",
      resolution: "finalized",
    });
    expect(await env.bundleStore.get(env.projectKey, created.value.id)).toBeUndefined();
    expect(await exists(env.bundleStore.archivePath(env.projectKey, created.value.id))).toBe(true);
    expect(await env.bundleStore.listJournalPaths(env.projectKey)).toEqual([]);
  });

  it("fails closed on a corrupt journal until it is repaired", async () => {
    const env = await setup();
    const created = await createBundleProposal(env.options, {
      summary: "Blocked by corrupt journal",
      operations: [
        { action: "upsert", scope: "domain", category: "convention", name: "x", content: "body" },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    await mkdir(env.bundleStore.journalDir(env.projectKey), { recursive: true });
    const corruptPath = join(env.bundleStore.journalDir(env.projectKey), "broken.json");
    await writeFile(corruptPath, "{not json", "utf8");

    const recovered = await recoverBundleTransactions({
      projectKey: env.projectKey,
      bundleStore: env.bundleStore,
    });
    expect(recovered.ok).toBe(false);
    if (recovered.ok) return;
    expect(recovered.code).toBe("E_MEMORY_UNAVAILABLE");
    expect(recovered.message).toContain(corruptPath);
    expect(await exists(corruptPath)).toBe(true);

    const confirmed = await confirmBundle(env.options, created.value.id);
    expect(confirmed.ok).toBe(false);
    if (confirmed.ok) return;
    expect(confirmed.code).toBe("E_MEMORY_UNAVAILABLE");
    expect((await env.selfStore.read()).entries).toEqual([]);
    expect((await env.bundleStore.get(env.projectKey, created.value.id))?.status).toBe("pending");
    expect(await env.bundleStore.listJournalPaths(env.projectKey)).toEqual([corruptPath]);
    expect((await readdir(env.bundleStore.journalDir(env.projectKey))).sort()).toEqual([
      "broken.json",
    ]);
  });
});
