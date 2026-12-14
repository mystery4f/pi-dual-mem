/**
 * Snapshot lifecycle: a session freezes its first memory block, resume and
 * fork reuse the persisted block, compaction refreshes from disk, and
 * `/dual-mem refresh` appends a new snapshot.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-snapshot-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  return { root, dataDir, fake };
}

function snapshotEntry(data: unknown) {
  return {
    type: "custom",
    customType: "pi-dual-mem:snapshot",
    id: "snapshot-entry",
    parentId: null,
    timestamp: new Date().toISOString(),
    data,
  };
}

function injected(event: ReturnType<typeof createBeforeAgentStartEvent>): string {
  return event.systemPromptOptions.sections["dual-mem-global"] ?? "";
}

async function save(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  content: string,
): Promise<void> {
  const tool = fake.tools.get("dual_mem_upsert");
  await tool?.execute(
    `save-${content}`,
    { scope: "global", category: "preference", name: content, content },
    undefined,
    undefined,
    ctx,
  );
}

describe("snapshot lifecycle", () => {
  it("keeps the current session prompt frozen while reads see the new entry", async () => {
    const { root, fake } = await setup();
    const ctx = createFakeContext({ cwd: root, sessionId: "session-a" });
    await save(fake, ctx, "first");
    const first = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", first, ctx);

    await save(fake, ctx, "second");
    const read = fake.tools.get("dual_mem_read");
    const readResult = await read?.execute("read-1", {}, undefined, undefined, ctx);
    expect(JSON.stringify(readResult?.content)).toContain("second");

    const second = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", second, ctx);
    expect(injected(second)).toBe(injected(first));
    expect(injected(second)).not.toContain("second");
    expect(
      fake.entries.filter((entry) => entry.customType === "pi-dual-mem:snapshot"),
    ).toHaveLength(1);
  });

  it("reuses the persisted snapshot after resume", async () => {
    const { root, fake } = await setup();
    const firstCtx = createFakeContext({ cwd: root, sessionId: "session-a" });
    await save(fake, firstCtx, "first");
    const first = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", first, firstCtx);
    const data = fake.entries[0]?.data;

    const resumedCtx = createFakeContext({
      cwd: root,
      sessionId: "session-a",
      branch: [snapshotEntry(data)],
    });
    const resumed = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", resumed, resumedCtx);
    expect(injected(resumed)).toBe(injected(first));
    expect(
      fake.entries.filter((entry) => entry.customType === "pi-dual-mem:snapshot"),
    ).toHaveLength(1);
  });

  it("reuses the parent snapshot after fork and keeps branches independent", async () => {
    const { root, fake } = await setup();
    const firstCtx = createFakeContext({ cwd: root, sessionId: "parent-session" });
    await save(fake, firstCtx, "parent fact");
    const first = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", first, firstCtx);
    const data = fake.entries[0]?.data;

    const forkCtx = createFakeContext({
      cwd: root,
      sessionId: "fork-session",
      branch: [snapshotEntry(data)],
    });
    const forkEvent = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", forkEvent, forkCtx);
    expect(injected(forkEvent)).toBe(injected(first));

    await save(fake, forkCtx, "fork fact");
    const forkAgain = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", forkAgain, forkCtx);
    expect(injected(forkAgain)).toBe(injected(first));

    const parentAgain = createBeforeAgentStartEvent();
    const parentResumeCtx = createFakeContext({
      cwd: root,
      sessionId: "parent-session",
      branch: [snapshotEntry(data)],
    });
    await fake.emit("before_agent_start", parentAgain, parentResumeCtx);
    expect(injected(parentAgain)).toBe(injected(first));
  });

  it("refreshes the snapshot after compaction", async () => {
    const { root, fake } = await setup();
    const ctx = createFakeContext({ cwd: root, sessionId: "session-a" });
    await save(fake, ctx, "first");
    await fake.emit("before_agent_start", createBeforeAgentStartEvent(), ctx);

    await save(fake, ctx, "second");
    await fake.emit("session_compact", { type: "session_compact" }, ctx);

    const snapshots = fake.entries.filter((entry) => entry.customType === "pi-dual-mem:snapshot");
    expect(snapshots).toHaveLength(2);
    const next = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", next, ctx);
    expect(injected(next)).toContain("second");
  });

  it("appends a new snapshot from /dual-mem refresh", async () => {
    const { root, fake } = await setup();
    const ctx = createFakeContext({ cwd: root, sessionId: "session-a" });
    await save(fake, ctx, "first");
    await fake.emit("before_agent_start", createBeforeAgentStartEvent(), ctx);
    await save(fake, ctx, "second");

    const command = fake.commands.get("dual-mem") as {
      handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
    };
    await command.handler("refresh", ctx as unknown as ExtensionCommandContext);
    expect(
      fake.entries.filter((entry) => entry.customType === "pi-dual-mem:snapshot"),
    ).toHaveLength(2);

    const next = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", next, ctx);
    expect(injected(next)).toContain("second");
  });
});
