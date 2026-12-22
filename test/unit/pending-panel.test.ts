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
import type { ProposalBundle } from "../../src/bundle-store.js";
import type { PendingWrite } from "../../src/pending.js";
import type { PendingBundleEntry } from "../../src/pending-bundles.js";
import type { ReviewItem } from "../../src/review-store.js";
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
    };
    return (bindings[binding] ?? []).includes(data);
  },
};

function makeItem(id: string, overrides: Partial<PendingWrite> = {}): PendingWrite {
  return {
    id,
    origin: "local",
    scope: "global",
    operation: "upsert",
    description: `upsert global (preference): ${id}`,
    createdAt: "2026-12-17T00:00:00.000Z",
    source: "dream",
    evidence: `evidence for ${id}`,
    provenance: "model",
    proposalOnly: true,
    execute: async () => ({
      content: [{ type: "text", text: `saved ${id}` }],
      details: { ok: true },
    }),
    ...overrides,
  };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makePanel(initial: PendingWrite[], overrides: Partial<PendingPanelOptions> = {}) {
  let items = [...initial];
  const done = vi.fn();
  const onChanged = vi.fn(async () => {});
  const confirm = vi.fn(async (item: PendingWrite) => {
    items = items.filter((entry) => entry.id !== item.id);
    return { ok: true, message: `Confirmed pending write ${item.id}` };
  });
  const reject = vi.fn((item: PendingWrite) => {
    items = items.filter((entry) => entry.id !== item.id);
    return { ok: true, message: `Rejected pending write ${item.id}; nothing was written.` };
  });
  const panel = new PendingPanel({
    theme: fakeTheme,
    keybindings,
    includeHistory: true,
    getItems: () => items,
    confirm,
    reject,
    onChanged,
    done,
    ...overrides,
  });
  return { panel, done, onChanged, confirm, reject };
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
    expect(text).toContain("Space mark · c/x batch");
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(80);
  });

  it("confirms the focused item on y and finishes when the queue empties", async () => {
    const { panel, confirm, done, onChanged } = makePanel([makeItem("pending-1")]);
    panel.handleInput("y");
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0].id).toBe("pending-1");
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
    expect(confirm.mock.calls.map((call) => call[0].id)).toEqual(["pending-1", "pending-3"]);
    expect(panel.items.map((item) => item.id)).toEqual(["pending-2"]);
    expect(panel.selectedIds).toEqual([]);
    expect(panel.resultMessage).toContain("pending-1:");
    expect(done).not.toHaveBeenCalled();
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
    const confirm = vi.fn(async () => ({ ok: false, message: "index limit exceeded" }));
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
    const { panel } = makePanel([makeItem("pending-1")], {
      confirm: vi.fn(async () => {
        throw new Error("disk full");
      }),
    });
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
      getPendingSummary: () => ({ total: 4, shared: 2, local: 2 }),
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

function makeBundlePanel(
  initial: readonly PendingBundleEntry[],
  overrides: Partial<PendingPanelOptions> = {},
) {
  let entries = [...initial];
  const done = vi.fn();
  const onChanged = vi.fn(async () => {});
  const confirmBundle = vi.fn(async (entry: PendingBundleEntry) => {
    entries = entries.filter((candidate) => candidate.id !== entry.id);
    return { ok: true, message: `Confirmed bundle ${entry.id}` };
  });
  const rejectBundle = vi.fn(async (entry: PendingBundleEntry) => {
    entries = entries.filter((candidate) => candidate.id !== entry.id);
    return { ok: true, message: `Rejected bundle ${entry.id}` };
  });
  const refresh = vi.fn(async () => {});
  const panel = new PendingPanel({
    theme: fakeTheme,
    keybindings,
    includeHistory: true,
    getItems: () => [],
    getBundles: () => entries,
    confirm: vi.fn(async () => ({ ok: true, message: "" })),
    reject: vi.fn(() => ({ ok: true, message: "" })),
    confirmBundle,
    rejectBundle,
    refresh,
    onChanged,
    done,
    ...overrides,
  });
  return {
    panel,
    done,
    onChanged,
    confirmBundle,
    rejectBundle,
    refresh,
    setEntries(next: readonly PendingBundleEntry[]) {
      entries = [...next];
    },
  };
}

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
        {
          id: "bundle-a",
          bundle: bundleA,
          state: "pending",
          revision: "r1",
        },
        {
          id: "bundle-b",
          bundle: makeBundle("bundle-b"),
          state: "quarantine",
          detail: "Quarantine rule secret-assignment: api_key = [REDACTED]",
          revision: "r2",
        },
        {
          id: "bundle-c",
          bundle: makeBundle("bundle-c", { status: "refused" }),
          state: "refused",
          detail: "Refused by dream.",
          revision: "r3",
        },
        {
          id: "bundle-d",
          state: "invalid",
          detail: "bundle-d.json: Invalid JSON",
          revision: "r4",
          unreadable: true,
        },
      ],
      {
        visibleRows: 100,
        getMeta: () => ({ provisionalRefused: 1, quarantine: 3 }),
      },
    );
    const lines = panel.render(120);
    const text = lines.join("\n");
    expect(text).toContain(
      "Pending review · 1 pending · 1 quarantine · 1 invalid · 1 refused · 4 bundles",
    );
    expect(text).toContain("legacy refused 1");
    expect(text).toContain("❯ [pending] Consolidate auth notes");
    expect(text).toContain("[global] upsert rule-1 (+2) · gotcha");
    expect(text).not.toContain("3 ops:");
    expect(text).toContain("[quarantine] summary bundle-b");
    expect(text).toContain("Quarantine rule secret-assignment");
    expect(text).toContain("[refused] summary bundle-c");
    expect(text).toContain("Refused by dream.");
    expect(text).toContain("[invalid] (unreadable bundle)");
    expect(text).toContain("bundle-d.json: Invalid JSON");
    expect(text).not.toContain("1. [global] upsert rule-1");
    expect(text).not.toContain("reason: merge duplicates");
    expect(text).toContain("↑↓/jk move · Enter detail · y confirm bundle · r reject · Esc close");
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
    expect(detail).toContain("── Operations (3)");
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
    const entry: PendingBundleEntry = {
      id: "bundle-a",
      bundle: makeBundle("bundle-a"),
      state: "pending",
      revision: "r1",
    };
    const { panel, confirmBundle, onChanged, done } = makeBundlePanel([entry], { visibleRows: 40 });
    panel.handleInput("\r");
    expect(panel.mode).toBe("detail");
    const text = panel.render(120).join("\n");
    expect(text).toContain("── Summary");
    expect(text).toContain("summary bundle-a");
    expect(text).toContain("created    created 2026-12-17 00:00 UTC");
    expect(text).toContain("── Operations (1)");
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
    expect(confirmBundle.mock.calls[0]?.[0].id).toBe("bundle-a");
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(panel.bundles).toEqual([]);
    expect(panel.isFinished).toBe(true);
    expect(panel.resultMessage).toBe("Confirmed bundle bundle-a");
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("rejects a whole bundle with x and keeps blocking state labels visible", async () => {
    const entry: PendingBundleEntry = {
      id: "bundle-a",
      bundle: makeBundle("bundle-a"),
      state: "pending",
      revision: "r1",
    };
    const { panel, rejectBundle, done } = makeBundlePanel([entry]);
    panel.handleInput("x");
    await flush();
    expect(rejectBundle).toHaveBeenCalledTimes(1);
    expect(panel.resultMessage).toBe("Rejected bundle bundle-a");
    expect(panel.isFinished).toBe(true);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("blocks invalid, refused and quarantined bundles while allowing quarantine rejection", async () => {
    const confirmBundle = vi.fn(async () => ({ ok: true, message: "unexpected" }));
    const rejectBundle = vi.fn(async (entry: PendingBundleEntry) => ({
      ok: true,
      message: `Rejected bundle ${entry.id}`,
    }));
    const { panel } = makeBundlePanel(
      [
        {
          id: "bundle-bad",
          state: "invalid",
          detail: "bundle-bad.json: Invalid JSON",
          revision: "i",
          unreadable: true,
        },
        {
          id: "bundle-refused",
          bundle: makeBundle("bundle-refused", { status: "refused", operations: [] }),
          state: "refused",
          detail: "Refused by dream.",
          revision: "r",
        },
        {
          id: "bundle-q",
          bundle: makeBundle("bundle-q", { operations: [] }),
          state: "quarantine",
          detail: "Quarantine rule secret-assignment: preview",
          revision: "q",
        },
      ],
      { confirmBundle, rejectBundle },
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
    const confirmReviewItem = vi.fn(async () => ({ ok: true, message: "unexpected" }));
    const item: ReviewItem = {
      schema: 2,
      id: "single-q",
      projectKey: "project-q",
      kind: "single",
      revision: "r1",
      signature: "sig-single-q",
      title: "Quarantined single",
      summary: "Quarantined single",
      source: { kind: "dream" },
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:00:00.000Z",
      operations: [
        {
          action: "upsert",
          scope: "global",
          category: "convention",
          name: "quarantined-rule",
          description: "desc",
          content: "body",
          baseline: "absent",
          diff: { added: 1, removed: 0, summary: "new content" },
        },
      ],
      status: "pending",
      quarantine: "unsafe text",
      risks: ["quarantine"],
    };
    const { panel } = makePanel([], {
      getReviewItems: () => [item],
      confirmReviewItem,
    });
    panel.handleInput("y");
    await flush();
    expect(panel.resultMessage).toContain("Item single-q is quarantined");
    expect(confirmReviewItem).not.toHaveBeenCalled();
  });

  it("surfaces stale/conflict failures and clears the local label after a revision refresh", async () => {
    const entry: PendingBundleEntry = {
      id: "bundle-a",
      bundle: makeBundle("bundle-a"),
      state: "pending",
      revision: "r1",
    };
    const confirmBundle = vi.fn(async () => ({
      ok: false,
      state: "conflict" as const,
      message: "Operation 1 is stale: baseline changed. Nothing was applied.",
    }));
    const { panel, setEntries } = makeBundlePanel([entry], { confirmBundle });
    panel.handleInput("y");
    await flush();
    let text = panel.render(120).join("\n");
    expect(text).toContain("bundle-a");
    expect(text).toContain("Operation 1 is stale: baseline changed. Nothing was applied.");
    expect(text).toContain("Result: Operation 1 is stale: baseline changed. Nothing was applied.");
    expect(panel.isFinished).toBe(false);
    setEntries([
      {
        ...entry,
        revision: "r2",
        bundle: makeBundle("bundle-a", { updatedAt: "2026-12-17T00:01:00.000Z" }),
      },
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
    const entry: PendingBundleEntry = {
      id: "bundle-a",
      bundle: makeBundle("bundle-a"),
      state: "pending",
      revision: "r1",
    };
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
    const entry: PendingBundleEntry = {
      id: "bundle-a",
      bundle: makeBundle("bundle-a"),
      state: "pending",
      revision: "r1",
    };
    const confirmBundle = vi.fn(async () => ({
      ok: false,
      state: "invalid" as const,
      message: "Invalid proposal bundle.",
    }));
    const rejectBundle = vi.fn(async (target: PendingBundleEntry) => ({
      ok: true,
      message: `Rejected bundle ${target.id}`,
    }));
    const { panel } = makeBundlePanel([entry], { confirmBundle, rejectBundle });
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
    const entry: PendingBundleEntry = {
      id: "bundle-a",
      bundle: makeBundle("bundle-a"),
      state: "pending",
      revision: "r1",
    };
    const { panel } = makeBundlePanel([entry], {
      confirmBundle: vi.fn(async () => {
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
    const bundleEntry: PendingBundleEntry = {
      id: "bundle-a",
      bundle: makeBundle("bundle-a"),
      state: "pending",
      revision: "r1",
    };
    const { panel, confirm, reject } = makePanel([makeItem("legacy-1")], {
      getBundles: () => [bundleEntry],
      confirmBundle: vi.fn(async () => ({ ok: true, message: "confirmed bundle" })),
      rejectBundle: vi.fn(async () => ({ ok: true, message: "rejected bundle" })),
    });
    const initial = panel.render(120).join("\n");
    expect(initial).toContain("1 bundle");
    expect(initial).toContain("2 pending");
    expect(initial).toContain("summary bundle-a");
    expect(initial).toContain("legacy-1");
    panel.handleInput("down");
    panel.handleInput("y");
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0].id).toBe("legacy-1");
    expect(reject).not.toHaveBeenCalled();
    expect(panel.resultMessage).toBe("Confirmed pending write legacy-1");
    expect(panel.bundles).toHaveLength(1);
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
    const entry: PendingBundleEntry = {
      id: "bundle-a",
      bundle: makeBundle("bundle-a"),
      state: "pending",
      revision: "r1",
    };
    const failing = makeBundlePanel([entry], {
      refresh: vi.fn(async () => {
        if (fail) throw new Error("disk offline");
      }),
    });
    await failing.panel.refresh();
    let text = failing.panel.render(120).join("\n");
    expect(text).toContain("Refresh failed: disk offline");
    fail = false;
    failing.setEntries([
      entry,
      {
        id: "bundle-b",
        bundle: makeBundle("bundle-b"),
        state: "pending",
        revision: "r2",
      },
    ]);
    await failing.panel.refresh();
    text = failing.panel.render(120).join("\n");
    expect(text).not.toContain("Refresh failed");
    expect(text).toContain("bundle-b");
  });

  it("handles mouse selection, double-click expansion and wheel scrolling", () => {
    const first: PendingBundleEntry = {
      id: "bundle-a",
      bundle: makeBundle("bundle-a"),
      state: "pending",
      revision: "r1",
    };
    const second: PendingBundleEntry = {
      id: "bundle-b",
      bundle: makeBundle("bundle-b"),
      state: "pending",
      revision: "r2",
    };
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
