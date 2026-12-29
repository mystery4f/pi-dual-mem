/**
 * Direct tests for the split `/dual-mem` command modules: completion, formatting
 * and the exported handlers, exercised without registering the command.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import type { ChangeRecord } from "../../src/changes.js";
import { completeMemoryArgs, SUBCOMMAND_ITEMS } from "../../src/commands/memory-autocomplete.js";
import { runCapturesCommand } from "../../src/commands/memory-captures.js";
import {
  createDomain,
  fillConfigDefaultsCommand,
  openConfigPanel,
  selectSessionDomains,
} from "../../src/commands/memory-config.js";
import { showConflictsCommand } from "../../src/commands/memory-conflicts.js";
import { showEntries, showLog, undo } from "../../src/commands/memory-crud.js";
import { runDoctorCommand, runSearchCommand } from "../../src/commands/memory-diagnostics.js";
import {
  handleDreamNightly,
  handleDreamReset,
  handleDreamRetry,
  handleDreamSay,
  handleDreamSessionEnd,
  showDreamView,
} from "../../src/commands/memory-dream.js";
import { showFeedback } from "../../src/commands/memory-feedback.js";
import {
  countSnapshotEntries,
  estimateTokens,
  formatChange,
  percentOf,
  pickDomainsSection,
} from "../../src/commands/memory-format.js";
import { describeLibrary } from "../../src/commands/memory-libraries.js";
import type { MemoryCommandOptions } from "../../src/commands/memory-options.js";
import { showPendingPanel } from "../../src/commands/memory-pending.js";
import { handleQuarantine } from "../../src/commands/memory-quarantine.js";
import {
  audit,
  refreshSnapshot,
  resetUsageCounters,
  showStatus,
} from "../../src/commands/memory-status.js";
import { resolveConfig } from "../../src/config.js";
import { DREAM_ROUND_REQUEST_MAX_CHARS } from "../../src/dream-journal.js";
import { ReviewStore } from "../../src/review-store.js";
import { createFakeContext } from "../support/fake-pi.js";

function options(overrides: Partial<MemoryCommandOptions> = {}): MemoryCommandOptions {
  return {
    domainStores: {} as never,
    snapshots: {} as never,
    ...overrides,
  };
}

function context() {
  return createFakeContext() as unknown as ExtensionCommandContext & {
    testUi: ReturnType<typeof createFakeContext>["testUi"];
  };
}

function lastMessage(ctx: ReturnType<typeof context>): string {
  return ctx.testUi.notifications.at(-1)?.message ?? "";
}

describe("completeMemoryArgs", () => {
  const configured = options({
    ensureConfig: () => ({ domainDefinitions: { rust: { description: "Rust" } } }) as never,
  });

  it("offers every subcommand and no removed confirm/reject commands", () => {
    const values = (completeMemoryArgs("", configured) ?? []).map((item) => item.value);
    expect(values).toContain("status");
    expect(values).toContain("config-fill");
    expect(values).toContain("dream-view");
    expect(values).not.toContain("confirm");
    expect(values).not.toContain("reject");
    expect(SUBCOMMAND_ITEMS.map((item) => item.value)).toEqual(values);
  });

  it("filters by prefix and returns null when nothing matches", () => {
    expect((completeMemoryArgs("sh", configured) ?? []).map((item) => item.value)).toEqual([
      "show",
    ]);
    expect(completeMemoryArgs("config ", configured)).toBeNull();
    expect(completeMemoryArgs("zz", configured)).toBeNull();
  });

  it("offers show targets, domain new and capture arguments", () => {
    const showValues = (completeMemoryArgs("show ", configured) ?? []).map((item) => item.value);
    expect(showValues).toEqual(["all", "profile", "global", "self", "rust"]);
    expect((completeMemoryArgs("show r", configured) ?? []).map((item) => item.value)).toEqual([
      "rust",
    ]);
    expect((completeMemoryArgs("domain ", configured) ?? []).map((item) => item.value)).toEqual([
      "new",
    ]);
    expect((completeMemoryArgs("captures ", configured) ?? []).map((item) => item.value)).toEqual([
      "clear",
    ]);
    expect(
      (completeMemoryArgs("captures clear ", configured) ?? []).map((item) => item.value),
    ).toEqual(["archive"]);
    expect((completeMemoryArgs("dream-view ", configured) ?? []).map((item) => item.value)).toEqual(
      ["full", "light"],
    );
  });
});

describe("command formatting helpers", () => {
  const record: ChangeRecord = {
    id: "c1",
    timestamp: "2026-01-02T03:04:05.000Z",
    scope: "domain",
    domain: "rust",
    operation: "upsert",
    oldContent: null,
    newContent: "use cargo",
    oldCategory: null,
    newCategory: "gotcha",
    name: "cargo",
  };

  it("formats changes with scopes, moves and undo ids", () => {
    expect(formatChange(record).endsWith("rust upsert cargo")).toBe(true);
    const moved: ChangeRecord = {
      ...record,
      operation: "move",
      targetScope: "domain",
      targetDomain: "go",
      undoneId: "c0",
    };
    expect(formatChange(moved).endsWith("rust→go move cargo (undo of c0)")).toBe(true);
  });

  it("computes percentages, tokens and snapshot entry counts", () => {
    expect(percentOf(50, 100)).toBe(50);
    expect(percentOf(150, 100)).toBe(100);
    expect(percentOf(1, 0)).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("记忆")).toBe(2);
    expect(countSnapshotEntries("- one\n- two\n- (2 older entries hidden)\nplain")).toBe(2);
  });

  it("slices one domain or the self block out of the domains section", () => {
    const section = "## domains/self\nself line\n### rust\nrust line\n### go\ngo line";
    expect(pickDomainsSection(section, "all")).toBe(section);
    expect(pickDomainsSection(section, "profile")).toBe("");
    expect(pickDomainsSection(section, "self")).toBe(
      "## domains/self\nself line\n### rust\nrust line\n### go\ngo line",
    );
    expect(pickDomainsSection(section, "rust")).toBe("### rust\nrust line");
    expect(pickDomainsSection(section, "missing")).toBe("");
  });

  it("describes libraries with configured domains", () => {
    expect(describeLibrary("profile")).toBe("Profile memory");
    expect(describeLibrary("global")).toBe("Global memory");
    expect(describeLibrary("self")).toBe("This project (self domain)");
    expect(describeLibrary("rust", "Rust facts")).toBe("Domain rust — Rust facts");
    expect(describeLibrary("rust")).toBe("Domain rust");
  });
});

describe("direct handler calls", () => {
  it("resets usage counters and refreshes snapshots", async () => {
    const ctx = context();
    const reset = vi.fn(async () => {});
    await resetUsageCounters(ctx, options({ usage: { path: "/tmp/usage.json", reset } as never }));
    expect(reset).toHaveBeenCalledOnce();
    expect(lastMessage(ctx)).toBe("Deleted usage counters: /tmp/usage.json");

    await resetUsageCounters(ctx, options());
    expect(lastMessage(ctx)).toBe("Usage counters are unavailable.");

    const refresh = vi.fn(async () => {});
    await refreshSnapshot(ctx, options({ snapshots: { refresh } as never }));
    expect(refresh).toHaveBeenCalledWith(ctx);
    expect(lastMessage(ctx)).toContain("Memory snapshot refreshed");
  });

  it("reports missing stores and bad arguments without touching them", async () => {
    const ctx = context();
    await showEntries(
      ctx,
      options({ ensureConfig: () => ({ domainDefinitions: {} }) as never }),
      "nope",
    );
    expect(lastMessage(ctx)).toContain('Unknown library "nope"');

    const recent = vi.fn(async () => []);
    await showLog(ctx, options({ changeLog: { recent } as never }), "0");
    expect(lastMessage(ctx)).toBe("Usage: /dual-mem log [positive integer]");
    expect(recent).not.toHaveBeenCalled();

    await undo(ctx, options());
    expect(lastMessage(ctx)).toBe("The change log is not configured; nothing was changed.");

    await runCapturesCommand(ctx, options(), ["clear", "extra"]);
    expect(lastMessage(ctx)).toBe("Usage: /dual-mem captures | /dual-mem captures clear [archive]");

    await handleQuarantine(ctx, options(), []);
    expect(lastMessage(ctx)).toBe("Quarantine is not configured.");

    await showPendingPanel(ctx, options());
    expect(lastMessage(ctx)).toBe("Pending review is unavailable.");

    await showDreamView(ctx, options());
    expect(lastMessage(ctx)).toContain("Dream transcripts are unavailable");
  });

  it("routes doctor, search and config handlers' missing prerequisites", async () => {
    const ctx = context();
    const pi = {} as never;
    await runDoctorCommand(ctx, options());
    expect(lastMessage(ctx)).toContain("Doctor is unavailable");
    await showConflictsCommand(ctx, options());
    expect(lastMessage(ctx)).toBe("Conflicts are unavailable; no data directory is configured.");
    await runSearchCommand(ctx, options(), []);
    expect(lastMessage(ctx)).toBe("Usage: /dual-mem search <query...>");
    await selectSessionDomains(pi, ctx, options());
    expect(lastMessage(ctx)).toBe("Domain settings are unavailable; no changes were made.");
    await createDomain(ctx, options(), "rust", "Rust facts");
    expect(lastMessage(ctx)).toBe("No user config file is configured; the domain was not created.");
    await fillConfigDefaultsCommand(ctx, options());
    expect(lastMessage(ctx)).toBe("No user config file is configured; no defaults were written.");
    await openConfigPanel(ctx, options());
    expect(lastMessage(ctx)).toBe("No user config file is configured; the panel was not opened.");
  });

  it("routes dream handlers' argument and availability checks", async () => {
    const ctx = context();
    const dream = vi.fn(async () => {});
    await handleDreamSay(ctx, options({ dream }), []);
    expect(lastMessage(ctx)).toBe("Usage: /dual-mem dream-say <text...>");
    await handleDreamSay(ctx, options({ dream }), ["x".repeat(DREAM_ROUND_REQUEST_MAX_CHARS + 1)]);
    expect(lastMessage(ctx)).toContain("Dream round request must be at most");
    expect(dream).not.toHaveBeenCalled();

    await handleDreamNightly(ctx, options(), []);
    expect(lastMessage(ctx)).toBe("Dream is not configured.");
    await handleDreamNightly(ctx, options({ dream }), ["keep", "<memory-data>"]);
    expect(lastMessage(ctx)).toContain("reserved tag <memory-data>");
    expect(dream).not.toHaveBeenCalled();
    await handleDreamNightly(ctx, options({ dream }), ["focus", "on", "new"]);
    expect(dream).toHaveBeenLastCalledWith(ctx, { request: "focus on new", mode: "full" });
    dream.mockClear();
    await handleDreamSessionEnd(ctx, options(), []);
    expect(lastMessage(ctx)).toBe("Dream is not configured.");
    await handleDreamSessionEnd(ctx, options({ dream }), ["keep", "<memory-data>"]);
    expect(lastMessage(ctx)).toContain("reserved tag <memory-data>");
    expect(dream).not.toHaveBeenCalled();
    await handleDreamSessionEnd(ctx, options({ dream }), ["focus", "on", "new"]);
    expect(dream).toHaveBeenLastCalledWith(ctx, { request: "focus on new", mode: "light" });
    await handleDreamSessionEnd(ctx, options({ dream }), []);
    expect(dream).toHaveBeenLastCalledWith(ctx, { mode: "light" });

    await handleDreamRetry(ctx, options());
    expect(lastMessage(ctx)).toBe("Dream is not configured.");
    await handleDreamReset(ctx, options());
    expect(lastMessage(ctx)).toBe("Dream is not configured.");
  });

  it("views feedback and audits an empty store", async () => {
    const ctx = context();
    await showFeedback(ctx, options(), "0");
    expect(lastMessage(ctx)).toBe("Usage: /dual-mem feedback [1-50]");
    await showFeedback(
      ctx,
      options({ feedbackStore: { path: "/tmp/feedback.jsonl", recent: async () => [] } as never }),
      undefined,
    );
    expect(lastMessage(ctx)).toBe("No work-mode feedback recorded yet. File: /tmp/feedback.jsonl");

    const noopDomainStores = { resolveAll: async () => [] };
    await audit(ctx, options({ domainStores: noopDomainStores as never }));
    expect(lastMessage(ctx)).toContain("pi-dual-mem audit (read-only, nothing was changed)");
    expect(lastMessage(ctx)).toContain("No entries look like documentation");
  });

  it("renders status from empty stores", async () => {
    const ctx = context();
    await showStatus(
      ctx,
      options({
        domainStores: { resolveAll: async () => [] } as never,
        snapshots: {
          ensure: async () => ({ profile: "", global: "", domains: "" }),
        } as never,
      }),
    );
    expect(lastMessage(ctx)).toContain("pi-dual-mem status");
    expect(lastMessage(ctx)).toContain("snapshot: profile 0");
  });
});

describe("showConflictsCommand", () => {
  it("lists unresolved review and entry conflicts read-only", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-conflicts-command-"));
    const dataDir = join(root, "data");
    const projectKey = "project-a";
    const config = resolveConfig({ dataDir, project: { key: projectKey } });
    const reviewStore = new ReviewStore(dataDir);
    const historyDir = reviewStore.historyDir(projectKey);
    await mkdir(historyDir, { recursive: true });
    const item = (status: string, outcome: string, updatedAt: string) =>
      JSON.stringify(
        {
          schema: 2,
          id: "rev-1",
          projectKey,
          kind: "bundle",
          revision: `${updatedAt}:${status}`,
          signature: "sig-1",
          title: "Add rule",
          summary: "Add rule",
          source: { kind: "dream" },
          createdAt: "2026-12-23T12:00:00.000Z",
          updatedAt,
          operations: [],
          status,
          decision: { outcome, at: updatedAt, by: "user" },
        },
        null,
        2,
      );
    await writeFile(
      join(historyDir, "rev-1.json"),
      item("applied", "confirmed", "2026-12-23T12:23:00.000Z"),
      "utf8",
    );
    await writeFile(
      join(historyDir, "rev-1.sync-conflict-20261224-004145-ABCD123.json"),
      item("rejected", "rejected", "2026-12-23T12:25:00.000Z"),
      "utf8",
    );
    const entriesDir = join(dataDir, "global", "entries");
    await mkdir(entriesDir, { recursive: true });
    const entryText = "---\nname: fact\ntype: gotcha\n---\nbody\n";
    await writeFile(join(entriesDir, "fact.md"), entryText, "utf8");
    await writeFile(
      join(entriesDir, "fact.sync-conflict-20261224-004145-ABCD123.md"),
      entryText.replace("body", "other body"),
      "utf8",
    );
    const ctx = context();
    try {
      await showConflictsCommand(
        ctx,
        options({
          loadDoctorConfig: () => config,
          reviewStore,
          domainStores: {} as never,
        }),
      );
      const message = lastMessage(ctx);
      expect(message).toContain("sync conflicts: 2");
      expect(message).toContain("- review rev-1 [history] outcome diverged: confirmed vs declined");
      expect(message).toContain("rev-1.sync-conflict-20261224-004145-ABCD123.json");
      expect(message).toContain("- entry global entry content differs");
      expect(message).toContain("entry bodies are never merged");
      expect(ctx.testUi.notifications.at(-1)?.type).toBe("warning");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports when there are no conflicts", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-conflicts-command-"));
    const config = resolveConfig({
      dataDir: join(root, "data"),
      project: { key: "project-a" },
    });
    const ctx = context();
    try {
      await showConflictsCommand(ctx, options({ loadDoctorConfig: () => config }));
      expect(lastMessage(ctx)).toBe("No unresolved Syncthing conflicts.");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
