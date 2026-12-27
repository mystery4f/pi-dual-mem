/**
 * Pending lifecycle (ADR-0109): expiry is derived from createdAt + pending.expireDays
 * and projects expired pending items as system-withdrawn with no store write and
 * no rejection feedback; decided history stays untouched; the oldest pending age
 * reaches the pending panel title and the status bar.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProposalBundle } from "../../src/bundle-store.js";
import type { DomainStores } from "../../src/domain-stores.js";
import { formatPendingSummary } from "../../src/pending.js";
import { PendingQueue } from "../../src/pending-queue.js";
import type { PendingReview } from "../../src/pending-review.js";
import { encodeProjectKey } from "../../src/project-key.js";
import { type ReviewItem, ReviewStore, reviewOperationFromBundle } from "../../src/review-store.js";
import { buildStatus } from "../../src/status.js";
import { PendingPanel } from "../../src/ui/pending-panel.js";

const PROJECT_KEY = "pending-lifecycle-project";
const NOW = Date.parse("2026-12-26T12:00:00.000Z");
const DAY = 86_400_000;
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function makeDataDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-pending-lifecycle-"));
  roots.push(root);
  return join(root, "data");
}

function daysAgo(days: number, extraMs = 0): string {
  return new Date(NOW - days * DAY - extraMs).toISOString();
}

function makeItem(id: string, overrides: Partial<ReviewItem> = {}): ReviewItem {
  return {
    schema: 2,
    id,
    projectKey: PROJECT_KEY,
    kind: "single",
    revision: "r1",
    signature: `sig-${id}`,
    title: `Title ${id}`,
    summary: `Summary ${id}`,
    source: { kind: "dream" },
    createdAt: daysAgo(1),
    updatedAt: daysAgo(1),
    operations: [
      reviewOperationFromBundle({
        action: "upsert",
        scope: "global",
        category: "convention",
        name: "rule-a",
        description: "rule description",
        content: "rule body",
        baseline: "absent",
      }),
    ],
    status: "pending",
    ...overrides,
  };
}

function makeLegacyBundle(id: string, overrides: Partial<ProposalBundle> = {}): ProposalBundle {
  return {
    version: 1,
    id,
    projectKey: PROJECT_KEY,
    summary: "Legacy pending bundle",
    status: "pending",
    source: "dream",
    createdAt: daysAgo(8),
    updatedAt: daysAgo(8),
    operations: [
      {
        action: "upsert",
        scope: "global",
        category: "convention",
        name: "legacy-rule",
        description: "legacy description",
        content: "legacy body",
        baseline: "absent",
      },
    ],
    ...overrides,
  };
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function snapshotFiles(dir: string): Promise<Record<string, string>> {
  const entries = await readdir(dir, { recursive: true });
  const files: Record<string, string> = {};
  for (const entry of entries.sort()) {
    const path = join(dir, entry);
    try {
      files[entry] = await readFile(path, "utf8");
    } catch {
      // Directory entries are covered by their files.
    }
  }
  return files;
}

describe("pending lifecycle expiry", () => {
  it("projects an expired pending item as system-withdrawn with zero writes and no rejection feedback", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir, { expireDays: 7, now: () => NOW });
    const pendingDir = store.pendingDir(PROJECT_KEY);
    const historyDir = store.historyDir(PROJECT_KEY);
    await mkdir(pendingDir, { recursive: true });
    await mkdir(historyDir, { recursive: true });
    await writeJson(join(dataDir, "reviews", encodeProjectKey(PROJECT_KEY), "migrated-v2.json"), {
      version: 2,
      projectKey: PROJECT_KEY,
    });
    const expired = makeItem("expired-item", {
      createdAt: daysAgo(8),
      updatedAt: daysAgo(8),
    });
    await writeJson(join(pendingDir, "expired-item.json"), expired);
    const decided = makeItem("old-rejected", {
      status: "rejected",
      createdAt: daysAgo(40),
      updatedAt: daysAgo(39),
      decision: { outcome: "rejected", code: "duplicate", at: daysAgo(39), by: "user" },
    });
    await writeJson(join(historyDir, "old-rejected.json"), decided);

    const before = {
      pending: await snapshotFiles(pendingDir),
      history: await snapshotFiles(historyDir),
    };
    const listing = await store.listDetailed(PROJECT_KEY);

    expect(listing.pending).toEqual([]);
    const projected = listing.history.find((item) => item.id === "expired-item");
    expect(projected).toMatchObject({
      id: "expired-item",
      status: "withdrawn",
      decision: {
        outcome: "withdrawn",
        by: "system",
        reason: "expired",
        at: daysAgo(1),
      },
    });
    expect(listing.history.find((item) => item.id === "old-rejected")).toEqual(decided);
    const feedback = await store.recentRejections(PROJECT_KEY);
    expect(feedback.map((entry) => entry.id)).toEqual(["old-rejected"]);

    expect(await snapshotFiles(pendingDir)).toEqual(before.pending);
    expect(await snapshotFiles(historyDir)).toEqual(before.history);
  });

  it("keeps an item that has not reached its expireDays boundary pending", async () => {
    const dataDir = await makeDataDir();
    const store = new ReviewStore(dataDir, { expireDays: 7, now: () => NOW });
    await mkdir(store.pendingDir(PROJECT_KEY), { recursive: true });
    await writeJson(
      join(store.pendingDir(PROJECT_KEY), "fresh.json"),
      makeItem("fresh", { createdAt: daysAgo(7, -1), updatedAt: daysAgo(7, -1) }),
    );
    const listing = await store.listDetailed(PROJECT_KEY, { readOnly: true });
    expect(listing.pending.map((item) => [item.id, item.status])).toEqual([["fresh", "pending"]]);
    expect(listing.history).toEqual([]);
  });

  it("uses the configured expireDays and expires legacy pending sources on read", async () => {
    const dataDir = await makeDataDir();
    const encoded = encodeProjectKey(PROJECT_KEY);
    const store = new ReviewStore(dataDir, { expireDays: 10, now: () => NOW });
    await mkdir(store.pendingDir(PROJECT_KEY), { recursive: true });
    await writeJson(join(dataDir, "reviews", encoded, "migrated-v2.json"), {
      version: 2,
      projectKey: PROJECT_KEY,
    });
    const eightDaysOld = makeItem("slow-item", {
      createdAt: daysAgo(8),
      updatedAt: daysAgo(8),
    });
    await writeJson(join(store.pendingDir(PROJECT_KEY), "slow-item.json"), eightDaysOld);

    const stayed = await store.listDetailed(PROJECT_KEY);
    expect(stayed.pending.map((item) => item.id)).toEqual(["slow-item"]);

    const shorter = new PendingQueue({ dataDir, expireDays: 7, now: () => NOW });
    const shortRead = await shorter.read(PROJECT_KEY);
    expect(shortRead.items.map((item) => [item.id, item.status])).toEqual([
      ["slow-item", "withdrawn"],
    ]);
    expect(shortRead.summary.total).toBe(0);

    const legacyDataDir = await makeDataDir();
    const legacyDir = join(legacyDataDir, "provisional", encoded, "bundles", "active");
    await writeJson(join(legacyDir, "legacy-old.json"), makeLegacyBundle("legacy-old"));
    const legacyQueue = new PendingQueue({ dataDir: legacyDataDir, expireDays: 7, now: () => NOW });
    const legacyRead = await legacyQueue.read(PROJECT_KEY);
    expect(legacyRead.items.map((item) => [item.id, item.status])).toEqual([
      ["legacy-old", "withdrawn"],
    ]);
    expect(legacyRead.summary.total).toBe(0);
  });

  it("reports the oldest pending age in the summary, status bar and panel title", async () => {
    const dataDir = await makeDataDir();
    const encoded = encodeProjectKey(PROJECT_KEY);
    const pendingDir = join(dataDir, "reviews", encoded, "pending");
    await writeJson(join(dataDir, "reviews", encoded, "migrated-v2.json"), {
      version: 2,
      projectKey: PROJECT_KEY,
    });
    await writeJson(
      join(pendingDir, "older.json"),
      makeItem("older", { createdAt: daysAgo(3), updatedAt: daysAgo(3) }),
    );
    await writeJson(
      join(pendingDir, "newer.json"),
      makeItem("newer", { createdAt: daysAgo(1), updatedAt: daysAgo(1) }),
    );
    const queue = new PendingQueue({ dataDir, expireDays: 7, now: () => NOW });
    const read = await queue.read(PROJECT_KEY);
    expect(read.summary.oldestPendingDays).toBe(3);
    expect(formatPendingSummary({ total: 2, shared: 2, local: 0, oldestDays: 3 })).toBe(
      "pending: 2 (shared 2 · local 0) · oldest 3d",
    );

    const status = await buildStatus(
      { resolveAll: async () => [] } as unknown as DomainStores,
      {} as ExtensionContext,
      12_000,
      { total: 2, shared: 2, local: 0, oldestDays: 3 },
    );
    expect(stripTerminalSequences(status.folded.pending ?? "")).toContain("oldest 3d");
    expect(stripTerminalSequences(status.expanded.actions?.[0] ?? "")).toContain(
      "pending: 2 (shared 2 · local 0) · oldest 3d",
    );

    const theme = {
      fg: (_color: string, text: string) => text,
      bold: (text: string) => text,
    } as unknown as Theme;
    const pendingReview: PendingReview = {
      reconcile: async () => {},
      refresh: async () => {},
      listItems: () => [
        {
          id: "older",
          kind: "review-item",
          shape: "single",
          title: "Older item",
          summary: "Older item",
          state: "pending",
          revision: "r1",
          operations: [],
          domains: [],
          risks: [],
          sourceLabel: "dream",
          createdAt: daysAgo(3),
        },
        {
          id: "newer",
          kind: "review-item",
          shape: "single",
          title: "Newer item",
          summary: "Newer item",
          state: "pending",
          revision: "r1",
          operations: [],
          domains: [],
          risks: [],
          sourceLabel: "dream",
          createdAt: daysAgo(1),
        },
      ],
      meta: () => undefined,
      summary: () => ({ total: 2, shared: 2, local: 0, oldestDays: 3 }),
      confirm: async () => ({ ok: true, message: "ok" }),
      reject: async () => ({ ok: true, message: "ok" }),
      withdraw: async () => ({ ok: true, message: "ok" }),
    };
    const panel = new PendingPanel({
      theme,
      keybindings: { matches: () => false },
      pendingReview,
      done: vi.fn(),
      now: () => NOW,
    });
    const rendered = stripTerminalSequences(panel.render(120).join("\n"));
    expect(rendered).toContain("2 pending");
    expect(rendered).toContain("oldest 3d");
  });
});
