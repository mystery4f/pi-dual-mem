/**
 * Unit tests for the read-only durable dream transcript accessors: project
 * discovery, read-only JSONL opening, entry text/timestamps, runtime checkpoint
 * parsing and friendly failure messages.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DreamProjectStateStore } from "../../src/dream-state.js";
import {
  DREAM_VIEW_PACKAGE_MESSAGE,
  type DreamViewProjectData,
  dreamDurableRoot,
  listDreamViewProjects,
  loadDreamViewProject,
} from "../../src/dream-view.js";
import { encodeProjectKey } from "../../src/project-key.js";

const JSONL_MODULE = "@earendil-works/pi-durable/storage/jsonl/node";
const CHORD_MODULE = "@earendil-works/chord/context";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-view-"));
  roots.push(root);
  return root;
}

interface FakeStorageOptions {
  readonly failOpen?: Error;
  readonly entries?: readonly Record<string, unknown>[];
  readonly documents?: readonly Record<string, unknown>[];
  readonly documentValues?: Readonly<Record<string, unknown>>;
}

function fakeLoader(options: FakeStorageOptions = {}) {
  const open = vi.fn(async (_directory: string, _context: unknown, _openOptions?: unknown) => {
    if (options.failOpen !== undefined) throw options.failOpen;
    return {
      scanConversations: async () => ({ items: [{ id: 1 }, { id: 2 }] }),
      scanEntries: async (query: unknown) => {
        const conversationId = (query as { conversationId: number }).conversationId;
        return {
          items: (options.entries ?? []).filter((entry) => entry.conversationId === conversationId),
        };
      },
      scanDocuments: async () => ({ items: options.documents ?? [] }),
      document: async (id: unknown) => {
        const value = options.documentValues?.[String(id)];
        return value === undefined ? undefined : { value };
      },
      close: vi.fn(async () => undefined),
    };
  });
  const loader = vi.fn(async (specifier: string) => {
    if (specifier === JSONL_MODULE) {
      return { openNodeJsonlStorage: open };
    }
    if (specifier === CHORD_MODULE) {
      return { BACKGROUND_CONTEXT: { name: "background" } };
    }
    throw new Error(`unexpected module ${specifier}`);
  });
  return { loader, open };
}

const runtimeDocument = {
  id: "doc-1",
  kind: "pi-dual-mem.dream-runtime",
};

const runtimeValue = {
  projects: { project: 1 },
  checkpoints: {
    project: JSON.stringify({
      version: 1,
      projectKey: "project",
      rounds: 2,
      lastSuccessAt: "2026-12-17T00:00:00.000Z",
      lastScannedIds: ["a", "b"],
      pendingArchive: [1],
      updatedAt: "2026-12-17T01:00:00.000Z",
    }),
    broken: "{not json",
  },
  progress: {
    outcome: "running",
    stage: "asking-model",
    scanned: 2,
    total: 5,
    pending: 1,
    pendingShared: 1,
    pendingLocal: 0,
    queued: 2,
    updatedAt: "2026-12-19T10:31:00.000Z",
    unknownField: "dropped",
  },
};

describe("dream viewer accessors", () => {
  it("lists project directories under dream-durable sorted by name and ignores files", async () => {
    const dataDir = await tempDir();
    const root = dreamDurableRoot(dataDir);
    await mkdir(join(root, "github.com__org__b"), { recursive: true });
    await mkdir(join(root, "github.com__org__a"), { recursive: true });
    await writeFile(join(root, "loose.txt"), "not a project", "utf8");

    const listed = await listDreamViewProjects(dataDir);
    expect(listed.root).toBe(root);
    expect(listed.error).toBeUndefined();
    expect(listed.projects.map((project) => project.name)).toEqual([
      "github.com__org__a",
      "github.com__org__b",
    ]);
    expect(listed.projects[0]?.directory).toBe(join(root, "github.com__org__a"));
  });

  it("puts the current project first then sorts the remaining projects by name", async () => {
    const dataDir = await tempDir();
    const root = dreamDurableRoot(dataDir);
    const a = encodeProjectKey("github.com/org/a");
    const b = encodeProjectKey("github.com/org/b");
    const c = encodeProjectKey("github.com/org/c");
    for (const name of [a, b, c]) await mkdir(join(root, name), { recursive: true });

    const listed = await listDreamViewProjects(dataDir, { currentProjectKey: "github.com/org/c" });

    expect(listed.projects.map((project) => project.name)).toEqual([c, a, b]);
  });

  it("returns an empty project list when no durable storage exists", async () => {
    const dataDir = await tempDir();
    const listed = await listDreamViewProjects(dataDir);
    expect(listed.projects).toEqual([]);
    expect(listed.error).toBeUndefined();
  });

  it("reports an unreadable durable root with a friendly error", async () => {
    const dataDir = await tempDir();
    await writeFile(dreamDurableRoot(dataDir), "file where directory expected", "utf8");
    const listed = await listDreamViewProjects(dataDir);
    expect(listed.projects).toEqual([]);
    expect(listed.error).toContain("Could not read durable dream transcripts");
  });

  it("opens the JSONL store read-only and renders entries, metadata and checkpoints", async () => {
    const directory = await tempDir();
    const timestamp = Date.UTC(2026, 11, 19, 10, 30, 0);
    const { loader, open } = fakeLoader({
      documents: [runtimeDocument, { id: "doc-2", kind: "other" }],
      documentValues: { "doc-1": runtimeValue },
      entries: [
        {
          id: 1,
          conversationId: 1,
          kind: "pi.user",
          model: [{ role: "user", content: "Summarize my memory", timestamp }],
        },
        {
          id: 2,
          conversationId: 1,
          kind: "pi.assistant",
          model: [
            {
              role: "assistant",
              content: [
                { type: "thinking", thinking: "weigh the evidence" },
                { type: "text", text: "Final answer" },
              ],
              timestamp: timestamp + 1000,
            },
          ],
        },
        {
          id: 3,
          conversationId: 2,
          kind: "pi.reset",
          head: 42,
        },
        {
          id: 4,
          conversationId: 2,
          kind: "pi.note",
          data: { timestamp: timestamp + 2000, reason: "compaction" },
        },
      ],
    });

    const result = await loadDreamViewProject(directory, { loader });
    expect(open).toHaveBeenCalledWith(directory, { name: "background" }, { readOnly: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.name).toBe(directory.replace(/^.*[\\/]/, ""));
    expect(result.data.directory).toBe(directory);
    expect(result.data.projectKeys).toEqual(["project"]);
    expect(result.data.conversations).toEqual([
      { id: "1", entryCount: 2 },
      { id: "2", entryCount: 2 },
    ]);
    expect(result.data.documents).toEqual([
      { id: "doc-1", kind: "pi-dual-mem.dream-runtime" },
      { id: "doc-2", kind: "other" },
    ]);
    expect(result.data.entries[0]).toMatchObject({
      id: "1",
      kind: "pi.user",
      date: "2026-12-19 10:30",
      text: "Summarize my memory",
      messages: [{ role: "user", blocks: [{ type: "text", text: "Summarize my memory" }] }],
    });
    expect(result.data.entries[1]?.text).toContain("[thinking]\nweigh the evidence");
    expect(result.data.entries[1]?.text).toContain("Final answer");
    expect(result.data.entries[1]?.messages[0]).toMatchObject({
      role: "assistant",
      blocks: [
        { type: "thinking", thinking: "weigh the evidence" },
        { type: "text", text: "Final answer" },
      ],
    });
    expect(result.data.entries[2]?.text).toContain("Conversation reset (head #42)");
    expect(result.data.entries[2]).toMatchObject({ head: 42, messages: [] });
    expect(result.data.entries[3]?.text).toContain("Data:");
    expect(result.data.entries[3]?.data).toContain("compaction");
    expect(result.data.entries[3]?.messages).toEqual([]);
    expect(result.data.entries[3]?.date).toBe("2026-12-19 10:30");
    expect(result.data.checkpoints).toEqual([
      {
        projectKey: "project",
        rounds: 2,
        lastSuccessAt: "2026-12-17T00:00:00.000Z",
        lastScanned: 2,
        pendingArchive: 1,
        updatedAt: "2026-12-17T01:00:00.000Z",
      },
      { projectKey: "broken", error: expect.stringContaining("unreadable checkpoint JSON") },
    ]);
    expect(result.data.progress).toEqual({
      outcome: "running",
      stage: "asking-model",
      scanned: 2,
      total: 5,
      queued: 2,
      updatedAt: "2026-12-19T10:31:00.000Z",
    });
  });

  it("keeps tool calls, tool results and message metadata structured", async () => {
    const directory = await tempDir();
    const timestamp = Date.UTC(2026, 11, 19, 10, 30, 0);
    const { loader } = fakeLoader({
      entries: [
        {
          id: 1,
          conversationId: 1,
          kind: "pi.assistant",
          model: [
            {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  id: "call_1",
                  name: "dream_upsert",
                  arguments: { name: "x", content: "y" },
                },
                { type: "text", text: "checking" },
              ],
              stopReason: "toolUse",
              provider: "fake",
              model: "fake/m",
              timestamp,
            },
          ],
        },
        {
          id: 2,
          conversationId: 1,
          kind: "pi.tool-result",
          model: [
            {
              role: "toolResult",
              toolCallId: "call_1",
              toolName: "dream_upsert",
              content: [{ type: "text", text: "ok" }],
              isError: false,
              timestamp: timestamp + 1000,
            },
          ],
          data: { diagnostics: [] },
        },
        {
          id: 3,
          conversationId: 1,
          kind: "pi.note",
          data: "plain",
        },
      ],
    });

    const result = await loadDreamViewProject(directory, { loader });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const entries = result.data.entries;
    expect(entries[0]?.messages[0]).toMatchObject({
      role: "assistant",
      stopReason: "toolUse",
      provider: "fake",
      model: "fake/m",
      timestamp,
      blocks: [
        {
          type: "toolCall",
          id: "call_1",
          name: "dream_upsert",
          arguments: { name: "x", content: "y" },
        },
        { type: "text", text: "checking" },
      ],
    });
    expect(entries[1]?.messages[0]).toMatchObject({
      role: "toolResult",
      toolCallId: "call_1",
      toolName: "dream_upsert",
      isError: false,
      blocks: [{ type: "text", text: "ok" }],
    });
    expect(entries[1]?.text).toContain("ok");
    expect(entries[1]?.text).toContain("Data:");
    expect(entries[2]?.messages).toEqual([]);
    expect(entries[2]?.text).toBe("Data:\nplain");
  });
  it("returns a friendly message when the optional durable package is missing", async () => {
    const loader = async () => {
      throw Object.assign(new Error("Cannot find package '@earendil-works/pi-durable'"), {
        code: "ERR_MODULE_NOT_FOUND",
      });
    };
    const result = await loadDreamViewProject("/tmp/project", { loader });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain(DREAM_VIEW_PACKAGE_MESSAGE);
    expect(result.message).toContain("@earendil-works/pi-durable");
  });

  it("reports storage open failures without throwing", async () => {
    const { loader } = fakeLoader({ failOpen: new Error("permission denied") });
    const result = await loadDreamViewProject("/tmp/project", { loader });
    expect(result).toEqual({
      ok: false,
      message: "Could not read durable dream transcript: permission denied",
    });
  });

  it("reports scan failures and still closes the storage", async () => {
    const close = vi.fn(async () => undefined);
    const loader = async (specifier: string) => {
      if (specifier === JSONL_MODULE) {
        return {
          openNodeJsonlStorage: async () => ({
            scanConversations: async () => {
              throw new Error("corrupt scan");
            },
            scanEntries: async () => ({ items: [] }),
            scanDocuments: async () => ({ items: [] }),
            document: async () => undefined,
            close,
          }),
        };
      }
      if (specifier === CHORD_MODULE) return { BACKGROUND_CONTEXT: { name: "background" } };
      throw new Error("unexpected module");
    };
    const result = await loadDreamViewProject("/tmp/project", { loader });
    expect(result).toEqual({
      ok: false,
      message: "Could not read durable dream transcript: corrupt scan",
    });
    expect(close).toHaveBeenCalledTimes(1);
  });
  it("streams partial data as each conversation and the metadata are read", async () => {
    const directory = await tempDir();
    const { loader } = fakeLoader({
      documents: [runtimeDocument],
      documentValues: { "doc-1": runtimeValue },
      entries: [
        { id: 1, conversationId: 1, kind: "pi.user", model: [{ role: "user", content: "a" }] },
        { id: 2, conversationId: 2, kind: "pi.user", model: [{ role: "user", content: "b" }] },
      ],
    });
    const partials: DreamViewProjectData[] = [];
    const result = await loadDreamViewProject(directory, {
      loader,
      onPartial: (data) => partials.push(data),
    });
    expect(result.ok).toBe(true);
    // One partial after the conversations, one after the runtime document.
    expect(partials.length).toBe(2);
    expect(partials[0]?.conversations).toEqual([
      { id: "1", entryCount: 1 },
      { id: "2", entryCount: 1 },
    ]);
    expect(partials[0]?.documents).toEqual([]);
    expect(partials[1]?.projectKeys).toEqual(["project"]);
    expect(partials[1]?.progress?.outcome).toBe("running");
  });

  it("hands back partial data when the scan fails after reading a conversation", async () => {
    const loader = async (specifier: string) => {
      if (specifier === JSONL_MODULE) {
        return {
          openNodeJsonlStorage: async () => ({
            scanConversations: async () => ({ items: [{ id: 1 }, { id: 2 }] }),
            scanEntries: async (query: unknown) => {
              if ((query as { conversationId: number }).conversationId === 2) {
                throw new Error("corrupt scan");
              }
              return { items: [{ id: 1, conversationId: 1, kind: "pi.user" }] };
            },
            scanDocuments: async () => ({ items: [] }),
            document: async () => undefined,
            close: async () => undefined,
          }),
        };
      }
      if (specifier === CHORD_MODULE) return { BACKGROUND_CONTEXT: { name: "background" } };
      throw new Error("unexpected module");
    };
    const result = await loadDreamViewProject("/tmp/project", { loader });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("corrupt scan");
    expect(result.partial?.conversations).toEqual([{ id: "1", entryCount: 1 }]);
    expect(result.partial?.entries[0]?.kind).toBe("pi.user");
  });

  it("still reads conversations when the document scan fails", async () => {
    const loader = async (specifier: string) => {
      if (specifier === JSONL_MODULE) {
        return {
          openNodeJsonlStorage: async () => ({
            scanConversations: async () => ({ items: [{ id: 1 }] }),
            scanEntries: async () => ({
              items: [
                {
                  id: 1,
                  conversationId: 1,
                  kind: "pi.user",
                  model: [{ role: "user", content: "kept transcript" }],
                },
              ],
            }),
            scanDocuments: async () => {
              throw new Error("corrupt documents");
            },
            document: async () => undefined,
            close: async () => undefined,
          }),
        };
      }
      if (specifier === CHORD_MODULE) return { BACKGROUND_CONTEXT: { name: "background" } };
      throw new Error("unexpected module");
    };
    const result = await loadDreamViewProject("/tmp/project", { loader });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("corrupt documents");
    expect(result.partial?.conversations).toEqual([{ id: "1", entryCount: 1 }]);
    expect(result.partial?.entries.map((entry) => entry.text)).toEqual(["kept transcript"]);
  });

  it("keeps document summaries and conversations when reading a runtime document fails", async () => {
    const loader = async (specifier: string) => {
      if (specifier === JSONL_MODULE) {
        return {
          openNodeJsonlStorage: async () => ({
            scanConversations: async () => ({ items: [{ id: 1 }] }),
            scanEntries: async () => ({
              items: [{ id: 1, conversationId: 1, kind: "pi.user" }],
            }),
            scanDocuments: async () => ({
              items: [runtimeDocument, { id: "doc-2", kind: "other" }],
            }),
            document: async () => {
              throw new Error("corrupt document");
            },
            close: async () => undefined,
          }),
        };
      }
      if (specifier === CHORD_MODULE) return { BACKGROUND_CONTEXT: { name: "background" } };
      throw new Error("unexpected module");
    };
    const result = await loadDreamViewProject("/tmp/project", { loader });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("corrupt document");
    expect(result.partial?.conversations).toEqual([{ id: "1", entryCount: 1 }]);
    expect(result.partial?.documents).toEqual([
      { id: "doc-1", kind: "pi-dual-mem.dream-runtime" },
      { id: "doc-2", kind: "other" },
    ]);
  });
  it("lists shared-state-only projects and loads them without a durable package", async () => {
    const dataDir = await tempDir();
    const projectKey = "github.com/org/a";
    const encoded = encodeProjectKey(projectKey);
    const now = new Date("2026-12-20T00:00:00.000Z");
    const stateStore = new DreamProjectStateStore(dataDir);
    await stateStore.updateActive(projectKey, {
      runId: "run-a",
      sessionId: "session-a",
      pid: 1,
      hostname: "host",
      startedAt: "2026-12-19T23:59:50.000Z",
      heartbeatAt: "2026-12-19T23:59:59.000Z",
      stage: "scanning",
    });
    await mkdir(join(dataDir, "dreams", "state"), { recursive: true });
    await writeFile(join(dataDir, "dreams", "state", "broken.json"), "{not json", "utf8");

    const listed = await listDreamViewProjects(dataDir);
    expect(listed.projects).toContainEqual({
      name: encoded,
      directory: join(dreamDurableRoot(dataDir), encoded),
    });
    expect(listed.projects.some((project) => project.name === "broken")).toBe(false);

    const loader = async () => {
      throw new Error("durable package unavailable");
    };
    const loaded = await loadDreamViewProject(join(dreamDurableRoot(dataDir), encoded), {
      dataDir,
      now,
      loader,
    });
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.data.projectKeys).toEqual([projectKey]);
    expect(loaded.data.progress).toMatchObject({
      outcome: "running",
      stage: "scanning",
      project: projectKey,
      updatedAt: "2026-12-19T23:59:59.000Z",
    });
  });

  it("falls back to durable runtime progress when shared state is corrupt or missing, then prefers shared state", async () => {
    const dataDir = await tempDir();
    const projectKey = "github.com/org/b";
    const encoded = encodeProjectKey(projectKey);
    const directory = join(dreamDurableRoot(dataDir), encoded);
    const stateStore = new DreamProjectStateStore(dataDir);
    const statePath = stateStore.pathFor(projectKey);
    await mkdir(join(dataDir, "dreams", "state"), { recursive: true });
    await writeFile(statePath, "{broken", "utf8");
    const { loader } = fakeLoader({
      documents: [runtimeDocument],
      documentValues: { "doc-1": runtimeValue },
    });

    const corrupt = await loadDreamViewProject(directory, { dataDir, loader });
    expect(corrupt.ok).toBe(true);
    if (corrupt.ok) {
      expect(corrupt.data.progress).toMatchObject({
        outcome: "running",
        queued: 2,
      });
    }

    await rm(statePath, { force: true });
    const missing = await loadDreamViewProject(directory, { dataDir, loader });
    expect(missing.ok).toBe(true);
    if (missing.ok) expect(missing.data.progress?.outcome).toBe("running");

    const now = new Date("2026-12-20T00:00:00.000Z");
    await stateStore.finish(projectKey, {
      outcome: "completed",
      finishedAt: "2026-12-19T23:59:58.000Z",
    });
    const shared = await loadDreamViewProject(directory, { dataDir, now, loader });
    expect(shared.ok).toBe(true);
    if (shared.ok) {
      expect(shared.data.progress).toMatchObject({
        outcome: "completed",
        finishedAt: "2026-12-19T23:59:58.000Z",
        updatedAt: "2026-12-19T23:59:58.000Z",
      });
    }
  });

  it("projects a stale shared active run as interrupted with its heartbeat time", async () => {
    const dataDir = await tempDir();
    const projectKey = "github.com/org/stale";
    const encoded = encodeProjectKey(projectKey);
    const stateStore = new DreamProjectStateStore(dataDir);
    await stateStore.updateActive(projectKey, {
      runId: "run-a",
      sessionId: "session-a",
      pid: 1,
      hostname: "host",
      startedAt: "2026-12-19T23:00:00.000Z",
      heartbeatAt: "2026-12-19T23:00:10.000Z",
      stage: "scanning",
      queued: 1,
    });
    const loader = async () => {
      throw new Error("durable package unavailable");
    };
    const loaded = await loadDreamViewProject(join(dreamDurableRoot(dataDir), encoded), {
      dataDir,
      now: new Date("2026-12-19T23:05:00.000Z"),
      loader,
    });
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.data.progress).toMatchObject({
      outcome: "interrupted",
      finishedAt: "2026-12-19T23:00:10.000Z",
      updatedAt: "2026-12-19T23:00:10.000Z",
      project: projectKey,
      queued: 1,
    });
  });

  it("labels mode-scoped runtime storage keys in the viewer", async () => {
    const dataDir = await tempDir();
    const directory = join(dreamDurableRoot(dataDir), encodeProjectKey("project"));
    await mkdir(directory, { recursive: true });
    const { loader } = fakeLoader({
      documents: [runtimeDocument],
      documentValues: {
        "doc-1": {
          projects: { project: 1, "project::light": 2 },
          checkpoints: {
            "project::light": JSON.stringify({
              version: 1,
              projectKey: "project",
              rounds: 1,
              lastSuccessAt: "2026-12-17T00:00:00.000Z",
              lastScannedIds: [],
              pendingArchive: [],
              updatedAt: "2026-12-17T01:00:00.000Z",
            }),
          },
        },
      },
    });
    const loaded = await loadDreamViewProject(directory, { loader });
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.data.projectKeys).toEqual(["project", "project (light)"]);
    expect(loaded.data.checkpoints).toEqual([
      expect.objectContaining({ projectKey: "project (light)" }),
    ]);
  });
  it("selects the latest mode by default and filters transcripts and checkpoints by mode", async () => {
    const directory = await tempDir();
    const fullTime = Date.UTC(2026, 11, 10, 10, 0, 0);
    const lightTime = Date.UTC(2026, 11, 19, 10, 0, 0);
    const { loader } = fakeLoader({
      documents: [runtimeDocument],
      documentValues: {
        "doc-1": {
          projects: { project: 1, "project::light": 2 },
          checkpoints: {
            project: JSON.stringify({
              version: 1,
              projectKey: "project",
              rounds: 3,
              lastSuccessAt: new Date(fullTime).toISOString(),
              lastScannedIds: [],
              pendingArchive: [],
              updatedAt: new Date(fullTime).toISOString(),
            }),
            "project::light": JSON.stringify({
              version: 1,
              projectKey: "project",
              rounds: 4,
              lastSuccessAt: new Date(lightTime).toISOString(),
              lastScannedIds: [],
              pendingArchive: [],
              updatedAt: new Date(lightTime).toISOString(),
            }),
          },
        },
      },
      entries: [
        {
          id: 1,
          conversationId: 1,
          kind: "pi.user",
          model: [{ role: "user", content: "full round", timestamp: fullTime }],
        },
        {
          id: 2,
          conversationId: 2,
          kind: "pi.user",
          model: [{ role: "user", content: "light round", timestamp: lightTime }],
        },
      ],
    });

    const latest = await loadDreamViewProject(directory, { loader });
    expect(latest.ok).toBe(true);
    if (!latest.ok) return;
    expect(latest.data.mode).toBe("light");
    expect(latest.data.conversations).toEqual([{ id: "2", entryCount: 1 }]);
    expect(latest.data.entries.map((entry) => entry.text)).toEqual(["light round"]);
    expect(latest.data.checkpoints).toEqual([
      expect.objectContaining({ projectKey: "project (light)", rounds: 4 }),
    ]);

    const full = await loadDreamViewProject(directory, { loader, mode: "full" });
    expect(full.ok).toBe(true);
    if (!full.ok) return;
    expect(full.data.mode).toBe("full");
    expect(full.data.conversations).toEqual([{ id: "1", entryCount: 1 }]);
    expect(full.data.entries.map((entry) => entry.text)).toEqual(["full round"]);
    expect(full.data.checkpoints).toEqual([
      expect.objectContaining({ projectKey: "project", rounds: 3 }),
    ]);
  });

  it("defaults to the mode with the newest entry when runtime metadata is not newer", async () => {
    const directory = await tempDir();
    const earlier = Date.UTC(2026, 11, 10, 10, 0, 0);
    const later = Date.UTC(2026, 11, 19, 10, 0, 0);
    const { loader } = fakeLoader({
      documents: [runtimeDocument],
      documentValues: { "doc-1": { projects: { project: 1, "project::light": 2 } } },
      entries: [
        {
          id: 1,
          conversationId: 1,
          kind: "pi.user",
          model: [{ role: "user", content: "older full", timestamp: earlier }],
        },
        {
          id: 2,
          conversationId: 2,
          kind: "pi.user",
          model: [{ role: "user", content: "newer light", timestamp: later }],
        },
      ],
    });
    const light = await loadDreamViewProject(directory, { loader });
    expect(light.ok).toBe(true);
    if (light.ok) expect(light.data.mode).toBe("light");

    const fullNewer = fakeLoader({
      documents: [runtimeDocument],
      documentValues: { "doc-1": { projects: { project: 1, "project::light": 2 } } },
      entries: [
        {
          id: 1,
          conversationId: 1,
          kind: "pi.user",
          model: [{ role: "user", content: "newer full", timestamp: later }],
        },
        {
          id: 2,
          conversationId: 2,
          kind: "pi.user",
          model: [{ role: "user", content: "older light", timestamp: earlier }],
        },
      ],
    });
    const full = await loadDreamViewProject(directory, { loader: fullNewer.loader });
    expect(full.ok).toBe(true);
    if (full.ok) {
      expect(full.data.mode).toBe("full");
      expect(full.data.entries.map((entry) => entry.text)).toEqual(["newer full"]);
    }
  });
});
