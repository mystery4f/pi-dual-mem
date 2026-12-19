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
import type { PendingWrite } from "../../src/pending.js";
import {
  PendingPanel,
  type PendingPanelKeybindings,
  type PendingPanelOptions,
} from "../../src/ui/pending-panel.js";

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
    expect(text).toContain("Pending writes (2)");
    expect(text).toContain("total 2 · shared 1 · local 1 · heuristic 1 · dream 1");
    expect(text).toContain("pending-1");
    expect(text).toContain("dream");
    expect(text).toContain("proposal-only");
    expect(text).toContain("Evidence: evidence for pending-1");
    expect(text).toContain("Cursor: ↑↓ move · Enter/y confirm · r reject");
    expect(text).toContain("Marked: space toggle · a toggle all · c confirm · x reject");
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(80);
  });

  it("confirms the focused item on Enter and finishes when the queue empties", async () => {
    const { panel, confirm, done, onChanged } = makePanel([makeItem("pending-1")]);
    panel.handleInput("\r");
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0].id).toBe("pending-1");
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(panel.items).toEqual([]);
    expect(panel.isFinished).toBe(true);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("rejects the focused item on r and keeps the panel open when items remain", async () => {
    const { panel, reject, done } = makePanel([makeItem("pending-1"), makeItem("pending-2")]);
    panel.handleInput("r");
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
    expect(panel.selectedIds()).toEqual(["pending-1", "pending-3"]);
    panel.handleInput("c");
    await flush();
    expect(confirm.mock.calls.map((call) => call[0].id)).toEqual(["pending-1", "pending-3"]);
    expect(panel.items.map((item) => item.id)).toEqual(["pending-2"]);
    expect(panel.selectedIds()).toEqual([]);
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
    expect(panel.selectedIds()).toEqual(["pending-1", "pending-2"]);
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
    panel.handleInput("\r");
    await flush();
    expect(panel.resultMessage).toContain("disk full");
    expect(panel.isFinished).toBe(false);
    panel.handleInput("r");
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
    const { panel } = makePanel(items, { visibleRows: 2 });
    let text = panel.render(80).join("\n");
    expect(text).toContain("pending-1");
    expect(text).toContain("pending-2");
    expect(text).not.toContain("pending-6");
    expect(text).toContain("… 4 below");
    for (let index = 0; index < 5; index += 1) panel.handleInput("down");
    text = panel.render(80).join("\n");
    expect(text).toContain("pending-6");
    expect(text).toContain("… 4 above");
  });

  it("renders a compact empty state that accepts confirm or cancel", () => {
    const { panel, done } = makePanel([]);
    const text = panel.render(60).join("\n");
    expect(text).toContain("No pending writes.");
    expect(text).toContain("Esc close");
    panel.handleInput("\x1b");
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("shows a backlog warning only when dream candidates reach maxPending", () => {
    const below = makePanel(
      [makeItem("pending-1"), makeItem("pending-2", { source: "heuristic" })],
      { maxPending: 2 },
    );
    expect(below.panel.render(140).join("\n")).not.toContain("pending dream backlog");

    const at = makePanel([makeItem("pending-1"), makeItem("pending-2", { source: "heuristic" })], {
      maxPending: 1,
    });
    expect(at.panel.render(140).join("\n")).toContain(
      "pending dream backlog: 1 candidate at or above curate.maxPending (1); dream runs still queue new proposals",
    );
  });
});
