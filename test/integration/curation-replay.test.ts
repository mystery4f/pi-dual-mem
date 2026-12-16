import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import type { ModelCurationProvider } from "../../src/model-curate.js";
import { seedUserConfig } from "../support/config.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";

interface SeedEntry {
  scope?: "global" | "domain";
  domain?: string;
  category: string;
  name: string;
  content: string;
  description: string;
}

interface StepExpectation {
  queued?: boolean;
  notificationContains?: string[];
  type?: string;
  messageContains?: string[];
}

interface ReplayStep {
  type: "prompt" | "command";
  text?: string;
  args?: string;
  expect?: StepExpectation;
}

interface ReplayExpectation {
  pending?: number;
  entryCount?: number;
  filesContain?: string[];
  writtenContains?: string[];
  changesExists?: boolean;
  changesContains?: string[];
}

interface ReplayCase {
  id: string;
  description: string;
  config: Record<string, unknown>;
  seed: SeedEntry[];
  steps: ReplayStep[];
  expect: ReplayExpectation;
}

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(config: Record<string, unknown>) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-replay-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, {
    dataDir,
    ...config,
    "curate.model": { provider: "eval", id: "fake" },
  });
  const modelCalls: string[] = [];
  const provider: ModelCurationProvider = {
    async complete(prompt) {
      modelCalls.push(prompt);
      throw new Error("replay evaluation must not call a model");
    },
  };
  const fake = createFakePi();
  piDualMemExtension(fake.api, {
    agentDir,
    cwd: root,
    createModelProvider: () => provider,
  });
  const ctx = createFakeContext({ cwd: root, sessionId: `replay-${Date.now()}` });
  return { root, dataDir, fake, ctx, modelCalls };
}

async function runCommand(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  args: string,
): Promise<{ message: string; type?: string }> {
  const command = fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  };
  await command.handler(args, ctx as unknown as ExtensionCommandContext);
  const notification = ctx.testUi.notifications.at(-1);
  return { message: notification?.message ?? "", type: notification?.type };
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(path)));
    else files.push(path);
  }
  return files;
}

function loadCases(): ReplayCase[] {
  const fixturePath =
    process.env.PI_DUAL_MEM_REPLAY_FIXTURE === undefined
      ? resolve(process.cwd(), "eval/curation/replay.json")
      : resolve(process.cwd(), process.env.PI_DUAL_MEM_REPLAY_FIXTURE);
  const raw = JSON.parse(readFileSync(fixturePath, "utf8")) as { cases: ReplayCase[] };
  return raw.cases;
}

describe("curation deterministic replay evaluation", () => {
  it("evaluates candidate usefulness and promotion decisions without model calls", async () => {
    const cases = loadCases();
    expect(cases.length).toBeGreaterThan(0);
    for (const replay of cases) {
      const { dataDir, fake, ctx, modelCalls } = await setup(replay.config);

      const upsert = fake.tools.get("dual_mem_upsert");
      for (const [index, entry] of replay.seed.entries()) {
        const params = {
          category: entry.category,
          name: entry.name,
          content: entry.content,
          description: entry.description,
          ...(entry.scope === undefined ? {} : { scope: entry.scope }),
          ...(entry.domain === undefined ? {} : { domain: entry.domain }),
        };
        const result = await upsert?.execute(
          `seed-${index}`,
          params as never,
          undefined,
          undefined,
          ctx,
        );
        expect(result?.isError, `${replay.id} seed ${index}`).not.toBe(true);
      }

      for (const step of replay.steps) {
        const notificationStart = ctx.testUi.notifications.length;
        if (step.type === "prompt") {
          const event = createBeforeAgentStartEvent();
          event.prompt = step.text ?? "";
          const results = (await fake.emit("before_agent_start", event, ctx)) as Array<
            { message?: { customType?: string } } | undefined
          >;
          const queued = results.some(
            (result) => result?.message?.customType === "pi-dual-mem:candidate",
          );
          if (step.expect?.queued !== undefined) {
            expect(queued, `${replay.id} prompt queued`).toBe(step.expect.queued);
          }
          const newNotifications = ctx.testUi.notifications.slice(notificationStart);
          if (step.expect?.notificationContains !== undefined) {
            const message = newNotifications.map((notification) => notification.message).join("\n");
            for (const fragment of step.expect.notificationContains) {
              expect(message, `${replay.id} prompt notification`).toContain(fragment);
            }
            if (step.expect.notificationContains.length === 0) {
              expect(newNotifications, `${replay.id} unexpected notification`).toEqual([]);
            }
          }
        } else {
          const result = await runCommand(fake, ctx, step.args ?? "");
          if (step.expect?.type !== undefined) {
            expect(result.type, `${replay.id} command type`).toBe(step.expect.type);
          }
          for (const fragment of step.expect?.messageContains ?? []) {
            expect(result.message, `${replay.id} command message`).toContain(fragment);
          }
        }
      }

      const status = await runCommand(fake, ctx, "status");
      if (replay.expect.pending !== undefined) {
        const match = /pending:\s*(\d+)/.exec(status.message);
        expect(match, `${replay.id} status pending parse`).not.toBeNull();
        expect(Number(match?.[1]), `${replay.id} pending`).toBe(replay.expect.pending);
      }

      const files = await listFiles(dataDir);
      const entryFiles = files.filter((file) => file.endsWith(".md"));
      if (replay.expect.entryCount !== undefined) {
        expect(entryFiles.length, `${replay.id} entry count`).toBe(replay.expect.entryCount);
      }
      if (replay.expect.filesContain !== undefined) {
        const normalized = files.map((file) => relative(dataDir, file).split("\\").join("/"));
        for (const fragment of replay.expect.filesContain) {
          expect(
            normalized.some((file) => file.includes(fragment)),
            `${replay.id} files contain ${fragment}`,
          ).toBe(true);
        }
      }
      if (replay.expect.writtenContains !== undefined) {
        const contents = await Promise.all(entryFiles.map((file) => readFile(file, "utf8")));
        const joined = contents.join("\n");
        for (const fragment of replay.expect.writtenContains) {
          expect(joined, `${replay.id} written content`).toContain(fragment);
        }
      }
      const changesPath = join(dataDir, "changes.jsonl");
      const changesExists = files.some((file) => resolve(file) === resolve(changesPath));
      if (replay.expect.changesExists !== undefined) {
        expect(changesExists, `${replay.id} changes exists`).toBe(replay.expect.changesExists);
      }
      if (replay.expect.changesContains !== undefined) {
        expect(changesExists, `${replay.id} changes exists for content`).toBe(true);
        const log = await readFile(changesPath, "utf8");
        for (const fragment of replay.expect.changesContains) {
          expect(log, `${replay.id} change log`).toContain(fragment);
        }
      }

      expect(modelCalls, `${replay.id} model calls`).toEqual([]);
    }
    console.log(`[replay-eval] cases=${cases.length} passed=${cases.length} modelCalls=0`);
  });
});
