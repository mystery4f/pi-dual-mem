/**
 * Unit tests for the interactive pending-write review panel: cursor movement,
 * marking, batch actions, single-item confirm/reject, failure handling and
 * width-safe rendering.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import type { BundleOperation, ProposalBundle } from "../../src/bundle-store.js";
import type { PendingSummary } from "../../src/pending.js";
import type { PendingMeta } from "../../src/pending-bundles.js";
import type {
  PendingReview,
  PendingReviewItem,
  PendingReviewOperation,
} from "../../src/pending-review.js";
import type { RejectionInput } from "../../src/review-store.js";
import {
  reviewOperationDomain,
  reviewOperationFromBundle,
  reviewOperationTarget,
} from "../../src/review-store.js";
import {
  PendingPanel,
  type PendingPanelKeybindings,
  type PendingPanelOptions,
} from "../../src/ui/pending-panel.js";
import { createMouseEvent } from "../support/fake-pi.js";

const fakeTheme = {
  fg: (_color: string, text: string) => text,
  bold: (text: string) => text,
} as unknown as Theme;

const keybindings: PendingPanelKeybindings = {
  matches(data, binding) {
    const bindings: Record<string, readonly string[]> = {
      "tui.select.up": ["up", "\x1b[A"],
      "tui.select.down": ["down", "\x1b[B"],
      "tui.select.confirm": ["enter", "\r", "\n"],
      "tui.select.cancel": ["escape", "\x1b", "\x03"],
      "tui.select.pageUp": ["pageup"],
      "tui.select.pageDown": ["pagedown"],
    };
    return (bindings[binding] ?? []).includes(data);
  },
};

function makeItem(id: string, overrides: Partial<PendingReviewItem> = {}): PendingReviewItem {
  const description = `upsert global (preference): ${id}`;
  const operation: PendingReviewOperation = {
    action: "upsert",
    target: `global:${id}`,
    scope: "global",
    name: id,
    domain: "global",
    description,
    baseline: "unknown",
    diffSummary: "pending write",
    added: 0,
    removed: 0,
  };
  return {
    id,
    kind: "pending-write",
    shape: "single",
    title: description,
    summary: description,
    state: "pending",
    revision: "2026-12-17T00:00:00.000Z",
    operations: [operation],
    domains: ["global"],
    evidence: { recordIds: [], note: `evidence for ${id}` },
    risks: [],
    sourceLabel: "local dream model proposal-only",
    origin: "local",
    source: "dream",
    provenance: "model",
    proposalOnly: true,
    createdAt: "2026-12-17T00:00:00.000Z",
    unreadable: false,
    ...overrides,
  };
}

function operationFromBundle(operation: BundleOperation): PendingReviewOperation {
  const review = reviewOperationFromBundle(operation);
  const action = review.action;
  return {
    action,
    target: reviewOperationTarget(review),
    scope: reviewOperationDomain(review),
    name: review.name,
    ...(review.domain === undefined ? {} : { domain: review.domain }),
    ...(review.category === undefined ? {} : { category: review.category }),
    ...(action === "delete" ? {} : { description: review.description ?? "" }),
    ...(action === "upsert" ? { content: review.content ?? "" } : {}),
    ...(review.reason === undefined ? {} : { reason: review.reason }),
    baseline: review.baseline,
    diffSummary: `+${review.diff.added} / -${review.diff.removed}`,
    added: review.diff.added,
    removed: review.diff.removed,
  };
}

function domainsOf(operations: readonly PendingReviewOperation[]): string[] {
  const seen = new Set<string>();
  const domains: string[] = [];
  for (const operation of operations) {
    const domain = operation.domain;
    if (domain === undefined || domain === "" || seen.has(domain)) continue;
    seen.add(domain);
    domains.push(domain);
  }
  return domains;
}

function bundleItem(
  bundle: ProposalBundle,
  state: PendingReviewItem["state"] = "pending",
  overrides: Partial<PendingReviewItem> = {},
): PendingReviewItem {
  const operations = bundle.operations.map(operationFromBundle);
  return {
    id: bundle.id,
    kind: "bundle",
    shape: "bundle",
    title: bundle.summary,
    summary: bundle.summary,
    state,
    revision: `${bundle.updatedAt}:${bundle.status}`,
    operations,
    domains: domainsOf(operations),
    ...(bundle.reason === undefined ? {} : { reason: bundle.reason }),
    ...(bundle.evidence === undefined
      ? {}
      : {
          evidence: {
            recordIds: [...(bundle.evidence.recordIds ?? [])],
            ...(bundle.evidence.note === undefined ? {} : { note: bundle.evidence.note }),
          },
        }),
    risks: state === "quarantine" ? ["quarantine"] : state === "stale" ? ["stale"] : [],
    ...(state === "quarantine" && overrides.stateDetail !== undefined
      ? { quarantine: overrides.stateDetail }
      : {}),
    sourceLabel: bundle.source,
    source: bundle.source,
    createdAt: bundle.createdAt,
    updatedAt: bundle.updatedAt,
    ...overrides,
  };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

type MakePanelOptions = Partial<Omit<PendingPanelOptions, "pendingReview">> & {
  confirm?: PendingReview["confirm"];
  reject?: PendingReview["reject"];
  withdraw?: PendingReview["withdraw"];
  meta?: PendingMeta | undefined;
  summary?: PendingSummary | undefined;
  includeHistory?: boolean;
};

function makePanel(initial: readonly PendingReviewItem[], overrides: MakePanelOptions = {}) {
  let items = [...initial];
  const {
    confirm: confirmOverride,
    reject: rejectOverride,
    withdraw: withdrawOverride,
    meta: metaOverride,
    summary: summaryOverride,
    ...panelOverrides
  } = overrides;
  const done = vi.fn();
  const onChanged = vi.fn(async () => {});
  const confirm = vi.fn(
    confirmOverride ??
      (async (id: string) => {
        items = items.filter((entry) => entry.id !== id);
        return { ok: true, message: `Confirmed pending write ${id}` };
      }),
  );
  const reject = vi.fn(
    rejectOverride ??
      (async (id: string, _rejection?: RejectionInput) => {
        items = items.filter((entry) => entry.id !== id);
        return { ok: true, message: `Rejected pending write ${id}; nothing was written.` };
      }),
  );
  const withdraw = vi.fn(
    withdrawOverride ??
      (async (id: string) => {
        items = items.filter((entry) => entry.id !== id);
        return { ok: true, message: `Withdrew pending write ${id}; nothing was written.` };
      }),
  );
  const pendingReview: PendingReview = {
    reconcile: async () => {},
    refresh: async () => {},
    listItems: (kind) =>
      kind === "pending-write" ? items.filter((item) => item.kind === "pending-write") : items,
    meta: () => metaOverride,
    summary: () => summaryOverride ?? { total: items.length, shared: 0, local: items.length },
    confirm,
    reject,
    withdraw,
  };
  const panel = new PendingPanel({
    theme: fakeTheme,
    keybindings,
    includeHistory: true,
    pendingReview,
    onChanged,
    done,
    ...panelOverrides,
  });
  return { panel, done, onChanged, confirm, reject, withdraw };
}

describe("PendingPanel", () => {
  it("renders candidates, details and a count summary within the width", () => {
    const { panel } = makePanel([
      makeItem("pending-1", { origin: "shared" }),
      makeItem("pending-2", { source: "heuristic", provenance: "capture" }),
    ]);
    const lines = panel.render(80);
    const text = lines.join("\n");
    expect(text).toContain("Pending writes · 2 pending · 2 singles");
    expect(text).toContain("2 pending");
    expect(text).toContain("pending-1");
    expect(text).toContain("upsert");
    expect(text).toContain("[pending]");
    expect(text).toContain("[global] upsert pending-1");
    expect(text).toContain("Enter detail");
    expect(text).toContain("↑↓/jk move · Enter detail");
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(80);
  });

  it("confirms the focused item on y and finishes when the queue empties", async () => {
    const { panel, confirm, done, onChanged } = makePanel([makeItem("pending-1")]);
    panel.handleInput("y");
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toBe("pending-1");
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(panel.items).toEqual([]);
    expect(panel.isFinished).toBe(true);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("rejects the focused item after skipping the optional reason picker and keeps the panel open", async () => {
    const { panel, reject, done } = makePanel([makeItem("pending-1"), makeItem("pending-2")]);
    panel.handleInput("r");
    expect(reject).not.toHaveBeenCalled();
    panel.handleInput("0");
    await flush();
    expect(reject).toHaveBeenCalledTimes(1);
    expect(reject.mock.calls[0]?.[0]).toBe("pending-1");
    expect(panel.items.map((item) => item.id)).toEqual(["pending-2"]);
    expect(panel.resultMessage).toContain("Rejected pending write pending-1");
    expect(panel.isFinished).toBe(false);
    expect(done).not.toHaveBeenCalled();
  });

  it("confirms marked items in one batch with c and clears their marks", async () => {
    const { panel, confirm, done } = makePanel([
      makeItem("pending-1"),
      makeItem("pending-2"),
      makeItem("pending-3"),
    ]);
    panel.handleInput(" ");
    panel.handleInput("down");
    panel.handleInput("down");
    panel.handleInput(" ");
    expect(panel.selectedIds).toEqual(["pending-1", "pending-3"]);
    panel.handleInput("c");
    await flush();
    expect(confirm.mock.calls.map((call) => call[0])).toEqual(["pending-1", "pending-3"]);
    expect(panel.items.map((item) => item.id)).toEqual(["pending-2"]);
    expect(panel.selectedIds).toEqual([]);
    expect(panel.resultMessage).toContain("pending-1:");
    expect(done).not.toHaveBeenCalled();
  });

  it("withdraws marked items in one batch with w and keeps current and batch hints separate", async () => {
    const { panel, withdraw, confirm, reject } = makePanel([
      makeItem("pending-1"),
      makeItem("pending-2"),
      makeItem("pending-3"),
    ]);
    panel.handleInput(" ");
    panel.handleInput("down");
    panel.handleInput("down");
    panel.handleInput(" ");
    expect(panel.selectedIds).toEqual(["pending-1", "pending-3"]);
    const text = panel.render(140).join("\n");
    expect(text).toContain("current: y confirm · r reject");
    expect(text).toContain("marked: Space mark · c/x/w batch");
    expect(text).not.toContain("y confirm · c/x");

    panel.handleInput("w");
    await flush();
    expect(withdraw).toHaveBeenCalledTimes(2);
    expect(withdraw.mock.calls.map((call) => call[0])).toEqual(["pending-1", "pending-3"]);
    expect(confirm).not.toHaveBeenCalled();
    expect(reject).not.toHaveBeenCalled();
    expect(panel.selectedIds).toEqual([]);
    expect(panel.items.map((item) => item.id)).toEqual(["pending-2"]);
    expect(panel.resultMessage).toContain("pending-1:");
  });

  it("reports a missing selection when w is pressed without marks", async () => {
    const { panel, withdraw } = makePanel([makeItem("pending-1")]);
    panel.handleInput("w");
    await flush();
    expect(withdraw).not.toHaveBeenCalled();
    expect(panel.resultMessage).toContain("No items marked");
  });

  it("rejects all marked items with x and reports a missing selection", async () => {
    const { panel, reject } = makePanel([makeItem("pending-1"), makeItem("pending-2")]);
    panel.handleInput("x");
    await flush();
    expect(reject).not.toHaveBeenCalled();
    expect(panel.resultMessage).toContain("No items marked");
    panel.handleInput("a");
    expect(panel.selectedIds).toEqual(["pending-1", "pending-2"]);
    panel.handleInput("x");
    await flush();
    expect(reject).toHaveBeenCalledTimes(2);
    expect(panel.isFinished).toBe(true);
  });

  it("keeps a failed item in the list and shows its error message", async () => {
    const confirm = vi.fn(async (_id: string) => ({
      ok: false,
      message: "index limit exceeded",
    }));
    const { panel } = makePanel([makeItem("pending-1")], { confirm });
    panel.handleInput("y");
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(panel.items.map((item) => item.id)).toEqual(["pending-1"]);
    expect(panel.resultMessage).toBe("index limit exceeded");
    expect(panel.isFinished).toBe(false);
    expect(panel.render(80).join("\n")).toContain("Result: index limit exceeded");
  });

  it("turns a thrown action into a failed result without leaving the panel busy", async () => {
    const confirm = vi.fn(async (_id: string) => {
      throw new Error("disk full");
    });
    const { panel } = makePanel([makeItem("pending-1")], { confirm });
    panel.handleInput("y");
    await flush();
    expect(panel.resultMessage).toContain("disk full");
    expect(panel.isFinished).toBe(false);
    panel.handleInput("r");
    panel.handleInput("0");
    await flush();
    expect(panel.items).toEqual([]);
    expect(panel.isFinished).toBe(true);
  });

  it("closes on Esc and on q", () => {
    const first = makePanel([makeItem("pending-1")]);
    first.panel.handleInput("\x1b");
    expect(first.panel.isFinished).toBe(true);
    expect(first.done).toHaveBeenCalledTimes(1);
    const second = makePanel([makeItem("pending-1")]);
    second.panel.handleInput("q");
    expect(second.panel.isFinished).toBe(true);
  });

  it("windows long queues around the cursor and shows omitted counts", () => {
    const items = Array.from({ length: 6 }, (_, index) => makeItem(`pending-${index + 1}`));
    const { panel } = makePanel(items, { visibleRows: 10 });
    let text = panel.render(80).join("\n");
    expect(text).toContain("pending-1");
    expect(text).toContain("pending-2");
    expect(text).not.toContain("pending-6");
    expect(text).toMatch(/↓ \d+ more/);
    for (let index = 0; index < 5; index += 1) panel.handleInput("down");
    text = panel.render(80).join("\n");
    expect(text).toContain("pending-6");
    expect(text).toMatch(/↑ \d+ more/);
  });

  it("renders a compact empty state that accepts confirm or cancel", () => {
    const { panel, done } = makePanel([]);
    const text = panel.render(60).join("\n");
    expect(text).toContain("No pending writes.");
    expect(text).toContain("Esc close");
    panel.handleInput("\x1b");
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("shows a backlog warning when pending cards reach maxPending", () => {
    const below = makePanel(
      [makeItem("pending-1"), makeItem("pending-2", { source: "heuristic" })],
      { maxPending: 3 },
    );
    expect(below.panel.render(140).join("\n")).not.toContain("pending dream backlog");

    const at = makePanel([makeItem("pending-1"), makeItem("pending-2", { source: "heuristic" })], {
      maxPending: 2,
    });
    expect(at.panel.render(140).join("\n")).toContain(
      "pending dream backlog: 2 candidates at or above curate.maxPending (2); dream runs still queue new proposals",
    );

    const summary = makePanel([makeItem("pending-1")], {
      maxPending: 4,
      summary: { total: 4, shared: 2, local: 2 },
    });
    expect(summary.panel.render(140).join("\n")).toContain(
      "pending dream backlog: 4 candidates at or above curate.maxPending (4); dream runs still queue new proposals",
    );
  });
});

function makeBundle(id: string, overrides: Partial<ProposalBundle> = {}): ProposalBundle {
  return {
    version: 1,
    id,
    projectKey: "project-a",
    summary: `summary ${id}`,
    status: "pending",
    source: "dream",
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    operations: [
      {
        action: "upsert",
        scope: "global",
        category: "gotcha",
        name: "rule-1",
        description: "desc",
        content: "body",
        baseline: "absent",
      },
    ],
    ...overrides,
  };
}

function makeBundlePanel(initial: readonly PendingReviewItem[], overrides: MakePanelOptions = {}) {
  let items = [...initial];
  const done = vi.fn();
  const onChanged = vi.fn(async () => {});
  const refresh = vi.fn(async () => {});
  const {
    confirm: confirmOverride,
    reject: rejectOverride,
    meta: metaOverride,
    summary: summaryOverride,
    ...panelOverrides
  } = overrides;
  const confirm = vi.fn(
    confirmOverride ??
      (async (id: string) => {
        const item = items.find((candidate) => candidate.id === id);
        items = items.filter((candidate) => candidate.id !== id);
        return {
          ok: true,
          message:
            item?.shape === "bundle" ? `Confirmed bundle ${id}` : `Confirmed pending write ${id}`,
        };
      }),
  );
  const reject = vi.fn(
    rejectOverride ??
      (async (id: string, _rejection?: RejectionInput) => {
        const item = items.find((candidate) => candidate.id === id);
        items = items.filter((candidate) => candidate.id !== id);
        return {
          ok: true,
          message:
            item?.shape === "bundle"
              ? `Rejected bundle ${id}`
              : `Rejected pending write ${id}; nothing was written.`,
        };
      }),
  );
  const pendingReview: PendingReview = {
    reconcile: async () => {},
    refresh: async () => {},
    listItems: (kind) =>
      kind === "pending-write" ? items.filter((item) => item.kind === "pending-write") : items,
    meta: () => metaOverride,
    summary: () => summaryOverride ?? { total: items.length, shared: 0, local: items.length },
    confirm,
    reject,
  };
  const panel = new PendingPanel({
    theme: fakeTheme,
    keybindings,
    includeHistory: true,
    pendingReview,
    refresh,
    onChanged,
    done,
    ...panelOverrides,
  });
  return {
    panel,
    done,
    onChanged,
    confirm,
    reject,
    confirmBundle: confirm,
    rejectBundle: reject,
    refresh,
    setEntries(next: readonly PendingReviewItem[]) {
      items = [...next];
    },
  };
}

describe("PendingPanel sync conflicts", () => {
  const conflictItem = makeItem("rev-1", {
    kind: "review-item",
    shape: "single",
    state: "conflict",
    stateDetail:
      "history: outcome diverged: confirmed vs declined · copies rev-1.sync-conflict-20261224-004145-ABCD123.json",
    sourceLabel: "dream",
    unreadable: undefined,
  });

  it("shows a conflict as its own row with conflict hints and no unreadable warning", () => {
    const { panel } = makePanel([conflictItem], {
      summary: { total: 1, shared: 1, local: 0 },
    });
    const text = panel.render(80).join("\n");
    expect(text).toContain("[conflict]");
    expect(text).toContain("1 conflict");
    expect(text).toContain("y keep canonical · r keep copy");
    expect(text).not.toContain("Unreadable review item file(s)");
  });

  it("resolves the conflict with y and r without opening the reject reason picker", async () => {
    const confirmPanel = makePanel([conflictItem]);
    confirmPanel.panel.handleInput("y");
    await flush();
    expect(confirmPanel.confirm).toHaveBeenCalledTimes(1);
    expect(confirmPanel.confirm.mock.calls[0]?.[0]).toBe("rev-1");

    const rejectPanel = makePanel([conflictItem, makeItem("pending-2")]);
    rejectPanel.panel.handleInput("r");
    await flush();
    expect(rejectPanel.reject).toHaveBeenCalledTimes(1);
    expect(rejectPanel.reject.mock.calls[0]?.[0]).toBe("rev-1");
    expect(rejectPanel.panel.resultMessage).toContain("rev-1");
  });
});

describe("PendingPanel proposal bundles", () => {
  it("renders bundle cards, ordered operations, state counts and hints within the width", () => {
    const bundleA = makeBundle("bundle-a", {
      summary: "Consolidate auth notes",
      reason: "merge duplicates",
      operations: [
        {
          action: "upsert",
          scope: "global",
          category: "gotcha",
          name: "rule-1",
          description: "desc",
          content: "body",
          baseline: "absent",
        },
        {
          action: "delete",
          scope: "domain",
          domain: "self",
          name: "old",
          baseline: "a".repeat(64),
        },
        {
          action: "create_domain",
          name: "auth",
          description: "Auth domain",
          baseline: "absent",
        },
      ],
    });
    const { panel } = makeBundlePanel(
      [
        bundleItem(bundleA, "pending", { revision: "r1" }),
        bundleItem(makeBundle("bundle-b"), "quarantine", {
          stateDetail: "Quarantine rule secret-assignment: api_key = [REDACTED]",
          quarantine: "Quarantine rule secret-assignment: api_key = [REDACTED]",
          revision: "r2",
        }),
        bundleItem(makeBundle("bundle-c", { status: "refused" }), "refused", {
          stateDetail: "Refused by dream.",
          revision: "r3",
        }),
        {
          id: "bundle-d",
          kind: "bundle",
          shape: "bundle",
          title: "(unreadable bundle)",
          summary: "(unreadable bundle)",
          state: "invalid",
          stateDetail: "bundle-d.json: Invalid JSON",
          revision: "r4",
          operations: [],
          domains: [],
          risks: [],
          sourceLabel: "bundle",
          unreadable: true,
        },
      ],
      {
        visibleRows: 100,
        meta: { provisionalRefused: 1, quarantine: 3 },
      },
    );
    const lines = panel.render(120);
    const text = lines.join("\n");
    expect(text).toContain(
      "Pending review · 1 pending · 1 quarantine · 1 invalid · 1 refused · 4 bundles",
    );
    expect(text).toContain("legacy refused 1");
    expect(text).toMatch(/❯\s+\[pending\] Consolidate auth notes/);
    expect(text).toMatch(/\[global\] upsert\s+rule-1 \(\+2\) · gotcha/);
    expect(text).not.toContain("3 ops:");
    expect(text).toContain("[quarantine] summary bundle-b");
    expect(text).toContain("Quarantine rule secret-assignment");
    expect(text).toContain("[refused] summary bundle-c");
    expect(text).toContain("Refused by dream.");
    expect(text).toContain("[invalid] (unreadable bundle)");
    expect(text).toContain("bundle-d.json: Invalid JSON");
    expect(text).not.toContain("1. [global] upsert rule-1");
    expect(text).not.toContain("reason: merge duplicates");
    expect(text).toContain("↑↓/jk move · Enter detail");
    for (const width of [40, 80, 120]) {
      for (const line of panel.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
    panel.handleInput("\r");
    let detail = panel.render(120).join("\n");
    for (let page = 0; page < 4; page += 1) {
      panel.handleInput("pagedown");
      detail += `\n${panel.render(120).join("\n")}`;
    }
    expect(detail).toContain("── Reason");
    expect(detail).toContain("merge duplicates");
    expect(detail).toContain("── Operations (3 · atomic)");
    expect(detail).toContain("1. [global] upsert rule-1 · gotcha");
    expect(detail).toContain("2. [self] delete old");
    expect(detail).toContain("3. [shared] create_domain auth");
    expect(detail).toContain("baseline absent");
    for (const width of [40, 80, 120]) {
      for (const line of panel.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it("expands bundle and operation details and confirms the whole bundle", async () => {
    const entry = bundleItem(makeBundle("bundle-a"), "pending", { revision: "r1" });
    const { panel, confirmBundle, onChanged, done } = makeBundlePanel([entry], {
      visibleRows: 40,
    });
    panel.handleInput("\r");
    expect(panel.mode).toBe("detail");
    const text = panel.render(120).join("\n");
    expect(text).toContain("── Summary");
    expect(text).toContain("summary bundle-a");
    expect(text).toContain("created    2026-12-17 00:00 UTC");
    expect(text).toContain("── Operations (1 · atomic)");
    expect(text).toContain("1. [global] upsert rule-1");
    expect(text).toContain("description (4/200)");
    expect(text).toContain("content (4/4000)");
    expect(text).toContain("baseline absent");
    panel.handleInput("\x1b");
    expect(panel.mode).toBe("list");
    expect(panel.render(120).join("\n")).not.toContain("── Summary");
    panel.handleInput("y");
    await flush();
    expect(confirmBundle).toHaveBeenCalledTimes(1);
    expect(confirmBundle.mock.calls[0]?.[0]).toBe("bundle-a");
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(panel.items).toEqual([]);
    expect(panel.isFinished).toBe(true);
    expect(panel.resultMessage).toBe("Confirmed bundle bundle-a");
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("rejects marked bundles in batch with x without reason prompt", async () => {
    const entry = bundleItem(makeBundle("bundle-a"), "pending", { revision: "r1" });
    const { panel, rejectBundle, done } = makeBundlePanel([entry]);
    panel.handleInput("x");
    await flush();
    expect(rejectBundle).not.toHaveBeenCalled();
    expect(panel.resultMessage).toContain("No items marked");

    panel.handleInput(" ");
    panel.handleInput("x");
    await flush();
    expect(rejectBundle).toHaveBeenCalledTimes(1);
    expect(rejectBundle).toHaveBeenCalledWith("bundle-a", undefined);
    expect(panel.resultMessage).toBe("Rejected bundle bundle-a");
    expect(panel.isFinished).toBe(true);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("blocks invalid, refused and quarantined bundles while allowing quarantine rejection", async () => {
    const confirmBundle = vi.fn(async (id: string) => ({
      ok: true,
      message: `unexpected ${id}`,
    }));
    const rejectBundle = vi.fn(async (id: string) => ({
      ok: true,
      message: `Rejected bundle ${id}`,
    }));
    const { panel } = makeBundlePanel(
      [
        {
          id: "bundle-bad",
          kind: "bundle",
          shape: "bundle",
          title: "(unreadable bundle)",
          summary: "(unreadable bundle)",
          state: "invalid",
          stateDetail: "bundle-bad.json: Invalid JSON",
          revision: "i",
          operations: [],
          domains: [],
          risks: [],
          sourceLabel: "bundle",
          unreadable: true,
        },
        bundleItem(makeBundle("bundle-refused", { status: "refused", operations: [] }), "refused", {
          stateDetail: "Refused by dream.",
          revision: "r",
        }),
        bundleItem(makeBundle("bundle-q", { operations: [] }), "quarantine", {
          stateDetail: "Quarantine rule secret-assignment: preview",
          quarantine: "Quarantine rule secret-assignment: preview",
          revision: "q",
        }),
      ],
      { confirm: confirmBundle, reject: rejectBundle },
    );
    panel.handleInput("y");
    await flush();
    expect(panel.resultMessage).toContain("Bundle bundle-bad is invalid and cannot be confirmed");
    panel.handleInput("r");
    await flush();
    expect(panel.resultMessage).toContain("Bundle bundle-bad is invalid and cannot be rejected");
    panel.handleInput("down");
    panel.handleInput("y");
    await flush();
    expect(panel.resultMessage).toContain(
      "Bundle bundle-refused was already refused; there is nothing to confirm",
    );
    panel.handleInput("r");
    await flush();
    expect(panel.resultMessage).toContain(
      "Bundle bundle-refused was already refused; there is nothing to reject",
    );
    panel.handleInput("down");
    panel.handleInput("y");
    await flush();
    expect(panel.resultMessage).toContain("Bundle bundle-q is quarantined");
    expect(confirmBundle).not.toHaveBeenCalled();
    expect(rejectBundle).not.toHaveBeenCalled();
    panel.handleInput("r");
    panel.handleInput("0");
    await flush();
    expect(rejectBundle).toHaveBeenCalledTimes(1);
    expect(panel.resultMessage).toBe("Rejected bundle bundle-q");
    expect(panel.isFinished).toBe(false);
  });

  it("labels quarantined single review items as Item in blocked messages", async () => {
    const confirmReviewItem = vi.fn(async (_id: string) => ({
      ok: true,
      message: "unexpected",
    }));
    const item: PendingReviewItem = {
      id: "single-q",
      kind: "review-item",
      shape: "single",
      title: "Quarantined single",
      summary: "Quarantined single",
      state: "quarantine",
      revision: "r1",
      operations: [
        {
          action: "upsert",
          target: "global:quarantined-rule",
          scope: "global",
          name: "quarantined-rule",
          description: "desc",
          content: "body",
          baseline: "absent",
          diffSummary: "+1 / -0",
          added: 1,
          removed: 0,
        },
      ],
      domains: [],
      risks: ["quarantine"],
      quarantine: "unsafe text",
      sourceLabel: "dream",
      source: "dream",
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:00:00.000Z",
    };
    const { panel } = makePanel([item], { confirm: confirmReviewItem });
    panel.handleInput("y");
    await flush();
    expect(panel.resultMessage).toContain("Item single-q is quarantined");
    expect(confirmReviewItem).not.toHaveBeenCalled();
  });

  it("surfaces stale/conflict failures and clears the local label after a revision refresh", async () => {
    const entry = bundleItem(makeBundle("bundle-a"), "pending", { revision: "r1" });
    const confirmBundle = vi.fn(async (id: string) => ({
      ok: false,
      state: "conflict" as const,
      message: `Operation 1 is stale: baseline changed. Nothing was applied. (${id})`,
    }));
    const { panel, setEntries } = makeBundlePanel([entry], { confirm: confirmBundle });
    panel.handleInput("y");
    await flush();
    let text = panel.render(120).join("\n");
    expect(text).toContain("bundle-a");
    expect(text).toContain("Operation 1 is stale: baseline changed. Nothing was applied.");
    expect(text).toContain("Result: Operation 1 is stale: baseline changed. Nothing was applied.");
    expect(panel.isFinished).toBe(false);
    setEntries([
      bundleItem(makeBundle("bundle-a", { updatedAt: "2026-12-17T00:01:00.000Z" }), "pending", {
        revision: "r2",
      }),
    ]);
    await panel.refresh();
    text = panel.render(120).join("\n");
    expect(text).toContain("summary bundle-a");
    expect(text).not.toContain("[conflict]");
    expect(text.split("Result:")[0]).not.toContain("Operation 1 is stale");
  });

  it("keeps bundle actions busy while the change callback runs", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entry = bundleItem(makeBundle("bundle-a"), "pending", { revision: "r1" });
    const { panel, confirmBundle, rejectBundle, refresh } = makeBundlePanel([entry], {
      onChanged: vi.fn(async () => {
        await gate;
      }),
    });
    panel.handleInput("y");
    await vi.waitFor(() => expect(confirmBundle).toHaveBeenCalledTimes(1));
    await flush();
    panel.handleInput("r");
    await panel.refresh();
    release();
    await flush();
    expect(confirmBundle).toHaveBeenCalledTimes(1);
    expect(rejectBundle).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("allows rejecting a parsed bundle after a local E_INVALID override", async () => {
    const entry = bundleItem(makeBundle("bundle-a"), "pending", { revision: "r1" });
    const confirmBundle = vi.fn(async (_id: string) => ({
      ok: false,
      state: "invalid" as const,
      message: "Invalid proposal bundle.",
    }));
    const rejectBundle = vi.fn(async (id: string) => ({
      ok: true,
      message: `Rejected bundle ${id}`,
    }));
    const { panel } = makeBundlePanel([entry], { confirm: confirmBundle, reject: rejectBundle });
    panel.handleInput("y");
    await flush();
    expect(panel.render(120).join("\n")).toContain("bundle-a");
    panel.handleInput("r");
    panel.handleInput("0");
    await flush();
    expect(rejectBundle).toHaveBeenCalledTimes(1);
    expect(panel.resultMessage).toBe("Rejected bundle bundle-a");
  });

  it("turns thrown bundle actions into an error label and keeps the panel open", async () => {
    const entry = bundleItem(makeBundle("bundle-a"), "pending", { revision: "r1" });
    const { panel } = makeBundlePanel([entry], {
      confirm: vi.fn(async () => {
        throw new Error("lock busy");
      }),
    });
    panel.handleInput("y");
    await flush();
    const text = panel.render(120).join("\n");
    expect(text).toContain("bundle-a");
    expect(text).toContain("Proposal bundle bundle-a failed: lock busy");
    expect(panel.isFinished).toBe(false);
  });

  it("keeps legacy pending writes selectable alongside bundles", async () => {
    const entry = bundleItem(makeBundle("bundle-a"), "pending", { revision: "r1" });
    const { panel, confirm, reject } = makeBundlePanel([entry, makeItem("legacy-1")]);
    const initial = panel.render(120).join("\n");
    expect(initial).toContain("1 bundle");
    expect(initial).toContain("2 pending");
    expect(initial).toContain("summary bundle-a");
    expect(initial).toContain("legacy-1");
    panel.handleInput("down");
    panel.handleInput("y");
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toBe("legacy-1");
    expect(reject).not.toHaveBeenCalled();
    expect(panel.resultMessage).toBe("Confirmed pending write legacy-1");
    expect(panel.items).toHaveLength(1);
    expect(panel.isFinished).toBe(false);
  });

  it("refreshes on a timer and reports refresh failures", async () => {
    vi.useFakeTimers();
    try {
      const refresh = vi.fn(async () => {});
      const { panel } = makeBundlePanel([], { refresh, refreshIntervalMs: 10 });
      expect(panel.render(80).join("\n")).toContain("No pending writes.");
      await vi.advanceTimersByTimeAsync(25);
      expect(refresh).toHaveBeenCalled();
      panel.handleInput("\x1b");
      expect(panel.isFinished).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    let fail = true;
    const entry = bundleItem(makeBundle("bundle-a"), "pending", { revision: "r1" });
    const failing = makeBundlePanel([entry], {
      refresh: vi.fn(async () => {
        if (fail) throw new Error("disk offline");
      }),
    });
    await failing.panel.refresh();
    let text = failing.panel.render(120).join("\n");
    expect(text).toContain("Refresh failed: disk offline");
    fail = false;
    failing.setEntries([entry, bundleItem(makeBundle("bundle-b"), "pending", { revision: "r2" })]);
    await failing.panel.refresh();
    text = failing.panel.render(120).join("\n");
    expect(text).not.toContain("Refresh failed");
    expect(text).toContain("bundle-b");
  });

  it("handles mouse selection, double-click expansion and wheel scrolling", () => {
    const first = bundleItem(makeBundle("bundle-a"), "pending", { revision: "r1" });
    const second = bundleItem(makeBundle("bundle-b"), "pending", { revision: "r2" });
    const { panel } = makeBundlePanel([first, second], { visibleRows: 40 });
    let lines = panel.render(120);
    const secondLine = lines.findIndex((line) => line.includes("bundle-b"));
    expect(secondLine).toBeGreaterThan(0);
    expect(
      panel.handleMouse(
        createMouseEvent({ type: "click", button: "left", y: secondLine, clickCount: 1 }),
      ),
    ).toEqual({ handled: true, render: true });
    expect(panel.cursor).toBe(1);
    lines = panel.render(120);
    const bundleBLine = lines.findIndex((line) => line.includes("bundle-b"));
    panel.handleMouse(
      createMouseEvent({ type: "click", button: "left", y: bundleBLine, clickCount: 2 }),
    );
    expect(panel.render(120).join("\n")).toContain("Summary");
    expect(
      panel.handleMouse(createMouseEvent({ type: "wheel", button: "left", wheelDelta: 1 })),
    ).toEqual({ handled: true, render: true });
  });
});
