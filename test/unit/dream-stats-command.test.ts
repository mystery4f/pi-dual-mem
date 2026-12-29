/**
 * `/dual-mem dream-stats`: the 7-day summary reads the same run record files
 * and shows call, failure, skip, candidate and model totals.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { completeMemoryArgs, SUBCOMMAND_ITEMS } from "../../src/commands/memory-autocomplete.js";
import { showDreamStats } from "../../src/commands/memory-dream.js";
import { COMMAND_USAGE } from "../../src/commands/memory-grammar.js";
import type { MemoryCommandOptions } from "../../src/commands/memory-options.js";
import { dreamRunRecordsDir, writeDreamRunRecord } from "../../src/dream-run-records.js";
import { createFakeContext } from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

function context() {
  return createFakeContext() as unknown as ExtensionCommandContext & {
    testUi: ReturnType<typeof createFakeContext>["testUi"];
  };
}

const NOW = new Date(2026, 11, 20, 12, 0, 0);

describe("/dual-mem dream-stats", () => {
  it("reports 7-day totals that match the run record files", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-stats-"));
    roots.push(root);
    const dataDir = join(root, "data");
    await writeDreamRunRecord(dataDir, {
      at: new Date(2026, 11, 19, 10, 0, 0).toISOString(),
      projectKey: "p",
      outcome: "completed",
      modelCalls: 1,
      model: "test/model-a",
      candidatesProduced: 2,
      mode: "light",
      cost: { modelCalls: 5, toolCalls: 4, promptChars: 12_000, estimatedTokens: 3_000 },
    });
    await writeDreamRunRecord(dataDir, {
      at: new Date(2026, 11, 18, 10, 0, 0).toISOString(),
      projectKey: "p",
      outcome: "failed",
      modelCalls: 1,
      model: "test/model-b",
      mode: "full",
      cost: { modelCalls: 2, toolCalls: 1, promptChars: 3_000, estimatedTokens: 800 },
      error: "provider timeout",
    });
    await writeDreamRunRecord(dataDir, {
      at: new Date(2026, 11, 17, 10, 0, 0).toISOString(),
      projectKey: "p",
      outcome: "skipped",
      modelCalls: 0,
      reason: "no-new-input: none",
    });
    await writeDreamRunRecord(dataDir, {
      at: new Date(2026, 11, 1, 10, 0, 0).toISOString(),
      projectKey: "p",
      outcome: "completed",
      modelCalls: 1,
      model: "test/old",
      candidatesProduced: 9,
    });
    const files = (await readdir(dreamRunRecordsDir(dataDir))).filter((name) =>
      name.endsWith(".json"),
    );
    expect(files).toHaveLength(4);

    const ctx = context();
    const options: MemoryCommandOptions = {
      domainStores: {} as never,
      snapshots: {} as never,
      ensureConfig: () => ({ dataDir }) as never,
      now: () => NOW,
    };
    await showDreamStats(ctx, options);
    const message = ctx.testUi.notifications.at(-1)?.message ?? "";
    expect(message).toContain("Dream stats (last 7 days)");
    expect(message).toContain("- runs: 3");
    expect(message).toContain("- executor starts: 2");
    expect(message).toContain("- failures: 1");
    expect(message).toContain("- skipped: 1");
    expect(message).toContain("- candidates produced: 2");
    expect(message).toContain("- models: test/model-a, test/model-b");
    expect(message).toContain("By mode:");
    expect(message).toContain(
      "- light: runs 1 · avg model calls 5 · avg tool calls 4 · avg prompt chars 12000 · avg estimated tokens 3000",
    );
    expect(message).toContain(
      "- full: runs 2 (1 with cost) · avg model calls 2 · avg tool calls 1 · avg prompt chars 3000 · avg estimated tokens 800",
    );
    expect(message).toContain(dreamRunRecordsDir(dataDir));
  });

  it("reports no configured data directory without reading files", async () => {
    const ctx = context();
    await showDreamStats(ctx, { domainStores: {} as never, snapshots: {} as never });
    expect(ctx.testUi.notifications.at(-1)?.message).toContain(
      "Dream stats are unavailable; no data directory is configured.",
    );
  });

  it("is listed in autocomplete and the command usage line", () => {
    expect(SUBCOMMAND_ITEMS.map((item) => item.value)).toContain("dream-stats");
    expect(COMMAND_USAGE).toContain("/dual-mem dream-stats");
    const values = (
      completeMemoryArgs("dream-", {
        domainStores: {} as never,
        snapshots: {} as never,
      }) ?? []
    ).map((item) => item.value);
    expect(values).toContain("dream-stats");
  });
});
