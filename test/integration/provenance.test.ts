/**
 * Provenance maintenance across the real tool and command surfaces: upsert,
 * confirmation, move, delete, undo, damaged-sidecar fail-closed and status path.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { ProvenanceStore, provenanceLevel } from "../../src/provenance.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";
import { resolvePendingViaPanel } from "../support/pending-panel.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(config: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-provenance-integration-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...config });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  const ctx = createFakeContext({ cwd: root, sessionId: "provenance-session" });
  return { root, dataDir, fake, ctx, provenance: new ProvenanceStore(dataDir) };
}

type ToolResult = {
  isError?: boolean;
  details?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string }>;
};

async function callTool(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  name: string,
  id: string,
  params: Record<string, unknown>,
): Promise<ToolResult> {
  const tool = fake.tools.get(name);
  const result = await tool?.execute(id, params, undefined, undefined, ctx);
  return result as ToolResult;
}

async function upsertEntry(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  id: string,
  params: Record<string, unknown>,
): Promise<ToolResult> {
  const result = await callTool(fake, ctx, "dual_mem_upsert", id, params);
  if (result.isError === true) throw new Error(`upsert failed: ${JSON.stringify(result.details)}`);
  return result;
}

async function runCommand(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  args: string,
): Promise<string> {
  const command = fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  };
  await command.handler(args, ctx as unknown as ExtensionCommandContext);
  return ctx.testUi.notifications.at(-1)?.message ?? "";
}

describe("provenance write paths", () => {
  it("records upsert, move, delete and undo-delete attribution", async () => {
    const { dataDir, fake, ctx, provenance } = await setup();
    await upsertEntry(fake, ctx, "p-upsert-alpha", {
      scope: "global",
      category: "preference",
      name: "alpha",
      content: "manual alpha",
    });
    await upsertEntry(fake, ctx, "p-upsert-beta", {
      scope: "global",
      category: "preference",
      name: "beta",
      content: "manual beta",
    });
    const initial = await provenance.read();
    expect(initial.ok).toBe(true);
    const original = initial.records["global/entries/alpha"];
    expect(original).toMatchObject({ level: "manual", source: "upsert" });
    if (original === undefined) throw new Error("missing provenance fixture");

    const move = await callTool(fake, ctx, "dual_mem_move", "p-move", {
      from: "global",
      to: "self",
      name: "alpha",
    });
    expect(move.isError).not.toBe(true);
    const moved = await provenance.read();
    expect(moved.records["global/entries/alpha"]).toBeUndefined();
    const movedKey = Object.keys(moved.records).find((key) => key.endsWith("/entries/alpha"));
    expect(movedKey).toBeDefined();
    expect(movedKey).toContain("domains/self/");
    if (movedKey === undefined) throw new Error("missing moved provenance");
    expect(moved.records[movedKey ?? ""]).toEqual(original);

    const deletion = await callTool(fake, ctx, "dual_mem_delete", "p-delete", {
      domain: "self",
      name: "alpha",
    });
    expect(deletion.isError).not.toBe(true);
    expect((await provenance.read()).records[movedKey ?? ""]).toBeUndefined();

    const undoMessage = await runCommand(fake, ctx, "undo");
    expect(undoMessage).toContain("deleted entry was restored");
    const restored = await provenance.read();
    expect(restored.records[movedKey ?? ""]).toMatchObject({ level: "manual", source: "legacy" });
    const selfDir = join(dataDir, ...movedKey.split("/").slice(0, -1));
    expect(provenanceLevel(restored, dataDir, selfDir, "alpha")).toBe("manual");
  });

  it("undoes a move and an added upsert without losing or leaving attribution", async () => {
    const { fake, ctx, provenance } = await setup();
    await upsertEntry(fake, ctx, "p-undo-alpha", {
      scope: "global",
      category: "preference",
      name: "alpha",
      content: "manual alpha",
    });
    const beforeMove = (await provenance.read()).records["global/entries/alpha"];
    if (beforeMove === undefined) throw new Error("missing provenance fixture");
    await callTool(fake, ctx, "dual_mem_move", "p-undo-move", {
      from: "global",
      to: "self",
      name: "alpha",
    });
    await runCommand(fake, ctx, "undo");
    const afterUndoMove = await provenance.read();
    expect(afterUndoMove.records["global/entries/alpha"]).toEqual(beforeMove);
    expect(Object.keys(afterUndoMove.records).some((key) => key.startsWith("domains/self/"))).toBe(
      false,
    );

    await upsertEntry(fake, ctx, "p-undo-gamma", {
      scope: "global",
      category: "preference",
      name: "gamma",
      content: "temporary gamma",
    });
    expect((await provenance.read()).records["global/entries/gamma"]).toBeDefined();
    await runCommand(fake, ctx, "undo");
    expect((await provenance.read()).records["global/entries/gamma"]).toBeUndefined();
  });

  it("records confirm attribution only after a confirm-policy pending write", async () => {
    const { fake, ctx, provenance } = await setup({ writePolicy: { global: "confirm" } });
    const pending = await upsertEntry(fake, ctx, "p-confirm", {
      scope: "global",
      category: "preference",
      name: "confirmed",
      content: "confirmed content",
    });
    expect(pending.details?.pendingId).toEqual(expect.any(String));
    const before = await provenance.read();
    expect(before.ok).toBe(false);
    expect(before.records["global/entries/confirmed"]).toBeUndefined();

    await resolvePendingViaPanel(fake, ctx, "confirm");
    expect((await provenance.read()).records["global/entries/confirmed"]).toMatchObject({
      level: "manual",
      source: "confirm",
    });
  });

  it("keeps a saved entry when the sidecar is damaged, fails closed, reports path in status and resets", async () => {
    const { dataDir, fake, ctx, provenance } = await setup();
    await mkdir(dataDir, { recursive: true });
    await writeFile(provenance.path, "{damaged", "utf8");
    const saved = await upsertEntry(fake, ctx, "p-damaged", {
      scope: "global",
      category: "preference",
      name: "alpha",
      content: "saved despite damaged provenance",
    });
    expect(saved.isError).not.toBe(true);
    expect(await readFile(provenance.path, "utf8")).toBe("{damaged");
    const blocked = await provenance.read();
    expect(blocked.ok).toBe(false);
    expect(provenanceLevel(blocked, dataDir, join(dataDir, "global", "entries"), "alpha")).toBe(
      "capture",
    );

    const status = await runCommand(fake, ctx, "status");
    expect(status).toContain(`provenance file: ${provenance.path}`);
    expect(status).toContain(`provenance unavailable: ${blocked.message ?? ""}`);

    await expect(
      provenance.reset([{ dir: join(dataDir, "global", "entries"), name: "alpha" }]),
    ).resolves.toEqual({ ok: true });
    expect((await provenance.read()).records["global/entries/alpha"]).toMatchObject({
      level: "manual",
      source: "legacy",
    });
  });
});
