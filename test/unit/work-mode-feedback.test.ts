/**
 * Work-mode feedback ledger and `/dual-mem feedback` view.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { registerMemoryCommand } from "../../src/commands/memory.js";
import {
  WORK_MODE_FEEDBACK_MAX_COMPLAINT_CHARS,
  WORK_MODE_FEEDBACK_MAX_COMPLAINTS,
  type WorkModeFeedbackRecord,
  WorkModeFeedbackStore,
} from "../../src/work-mode-feedback.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function tempStore(): Promise<{ root: string; store: WorkModeFeedbackStore }> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-feedback-"));
  roots.push(root);
  return { root, store: new WorkModeFeedbackStore(root) };
}

function record(overrides: Partial<WorkModeFeedbackRecord> = {}): WorkModeFeedbackRecord {
  return {
    version: 1,
    at: "2026-12-22T10:00:00.000Z",
    projectKey: "github.com/owner/repo",
    model: "test/model",
    reportPath: "/data/dreams/report.md",
    complaints: ["tool output was truncated"],
    ...overrides,
  };
}

describe("WorkModeFeedbackStore", () => {
  it("appends JSON lines chronologically and returns recent records newest first with a limit", async () => {
    const { root, store } = await tempStore();
    await store.append(record({ at: "2026-12-22T10:00:00.000Z", complaints: ["first"] }));
    await store.append(record({ at: "2026-12-22T11:00:00.000Z", complaints: ["second"] }));
    await store.append(record({ at: "2026-12-22T12:00:00.000Z", complaints: ["third"] }));

    expect(store.path).toBe(join(root, "feedback", "work-mode.jsonl"));
    const lines = (await readFile(store.path, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines.map((line) => JSON.parse(line).complaints[0])).toEqual([
      "first",
      "second",
      "third",
    ]);

    const all = await store.recent();
    expect(all.map((item) => item.complaints[0])).toEqual(["third", "second", "first"]);
    expect((await store.recent(2)).map((item) => item.complaints[0])).toEqual(["third", "second"]);
  });

  it("returns an empty list when the ledger does not exist", async () => {
    const { store } = await tempStore();
    expect(await store.recent()).toEqual([]);
  });

  it("skips malformed or wrong-shape lines and never throws for one bad line", async () => {
    const { store } = await tempStore();
    await mkdir(dirname(store.path), { recursive: true });
    const good = record({ complaints: ["kept"] });
    await writeFile(
      store.path,
      `${JSON.stringify(good)}\nnot json\n{"version":9,"at":"2026-12-22T10:00:00.000Z"}\n\n`,
      "utf8",
    );
    expect(await store.recent()).toEqual([good]);
  });

  it("rejects invalid records without writing anything", async () => {
    const { store } = await tempStore();
    const tooMany = Array.from(
      { length: WORK_MODE_FEEDBACK_MAX_COMPLAINTS + 1 },
      (_, index) => `complaint ${index}`,
    );
    await expect(store.append(record({ complaints: [] }))).rejects.toThrow("must not be empty");
    await expect(store.append(record({ complaints: tooMany }))).rejects.toThrow("at most");
    await expect(store.append(record({ complaints: [""] }))).rejects.toThrow("non-empty");
    await expect(
      store.append(
        record({ complaints: ["x".repeat(WORK_MODE_FEEDBACK_MAX_COMPLAINT_CHARS + 1)] }),
      ),
    ).rejects.toThrow("characters");
    await expect(store.append(record({ version: 2 as 1 }))).rejects.toThrow("version");
    await expect(store.append(record({ at: "not-a-date" }))).rejects.toThrow("timestamp");
    await expect(store.append(record({ projectKey: " " }))).rejects.toThrow("projectKey");
    await expect(store.append(record({ model: "" }))).rejects.toThrow("model");
    await expect(store.append(record({ reportPath: "" }))).rejects.toThrow("reportPath");
    expect(await store.recent()).toEqual([]);
  });

  it("accepts report-less records from runs that produced no candidates", async () => {
    const { store } = await tempStore();
    const reportless: WorkModeFeedbackRecord = {
      version: 1,
      at: "2026-12-22T10:00:00.000Z",
      projectKey: "github.com/owner/repo",
      model: "test/model",
      complaints: ["kept"],
    };
    await store.append(reportless);
    const line = JSON.parse((await readFile(store.path, "utf8")).trim()) as Record<string, unknown>;
    expect(line).not.toHaveProperty("reportPath");
    expect(await store.recent()).toEqual([reportless]);
  });

  it("does not treat the lock path as a record", async () => {
    const { store } = await tempStore();
    await store.append(record());
    await mkdir(`${store.path}.lock`, { recursive: true });
    expect(await store.recent()).toEqual([record()]);
  });
});

describe("/dual-mem feedback command", () => {
  async function runCommand(
    store: WorkModeFeedbackStore,
    args: string,
  ): Promise<Array<{ message: string; type?: string }>> {
    const fake = createFakePi();
    registerMemoryCommand(fake.api, {
      ensureConfig: () =>
        ({ dataDir: "/tmp/unused", projectKey: "p", projectAliases: [] }) as never,
      domainStores: {} as never,
      snapshots: {} as never,
      feedbackStore: store,
    });
    const ctx = createFakeContext({ cwd: "/tmp/feedback-project" });
    const command = fake.commands.get("dual-mem") as {
      handler(args: string, ctx: ExtensionContext): Promise<void>;
    };
    await command.handler(args, ctx as unknown as ExtensionContext);
    return ctx.testUi.notifications.map((item) => ({ message: item.message, type: item.type }));
  }

  it("reports an empty ledger with its path", async () => {
    const { store } = await tempStore();
    const notifications = await runCommand(store, "feedback");
    expect(notifications.at(-1)?.message).toBe(
      `No work-mode feedback recorded yet. File: ${store.path}`,
    );
  });

  it("lists records newest first with complaints and the file path", async () => {
    const { store } = await tempStore();
    await store.append(
      record({
        at: "2026-12-22T10:00:00.000Z",
        projectKey: "project/a",
        model: "provider/a",
        complaints: ["older complaint"],
      }),
    );
    await store.append(
      record({
        at: "2026-12-22T11:00:00.000Z",
        projectKey: "project/b",
        model: "provider/b",
        complaints: ["newer one", "newer two"],
      }),
    );
    const message = (await runCommand(store, "feedback")).at(-1)?.message ?? "";
    expect(message).toContain("- 2026-12-22T11:00:00.000Z · project/b · provider/b");
    expect(message).toContain("  - newer one");
    expect(message).toContain("  - newer two");
    expect(message).toContain("- 2026-12-22T10:00:00.000Z · project/a · provider/a");
    expect(message.indexOf("project/b")).toBeLessThan(message.indexOf("project/a"));
    expect(message.endsWith(`File: ${store.path}`)).toBe(true);

    const limited = (await runCommand(store, "feedback 1")).at(-1)?.message ?? "";
    expect(limited).toContain("project/b");
    expect(limited).not.toContain("project/a");
  });

  it("shows usage for invalid counts", async () => {
    const { store } = await tempStore();
    for (const args of [
      "feedback 0",
      "feedback 51",
      "feedback 1.5",
      "feedback abc",
      "feedback 2 3",
    ]) {
      expect((await runCommand(store, args)).at(-1)?.message).toBe(
        "Usage: /dual-mem feedback [1-50]",
      );
    }
  });
});
