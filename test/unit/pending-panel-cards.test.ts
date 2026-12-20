/**
 * Unit tests for the vertical card workbench semantics in PendingPanel:
 * legacy single cards, multi-operation bundle cards, width degradation,
 * theme semantic colors with text dual encoding and the optional rejection
 * reason flow.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import type { ProposalBundle } from "../../src/bundle-store.js";
import type { PendingWrite } from "../../src/pending.js";
import type { PendingBundleEntry } from "../../src/pending-bundles.js";
import type { RejectionInput } from "../../src/review-store.js";
import {
  PendingPanel,
  type PendingPanelKeybindings,
  type PendingPanelOptions,
} from "../../src/ui/pending-panel.js";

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

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeTheme(colors: Array<{ color: string; text: string }>): Theme {
  return {
    fg: (color: string, text: string) => {
      colors.push({ color, text });
      return text;
    },
    bold: (text: string) => text,
  } as unknown as Theme;
}

function makeLegacy(id: string): PendingWrite {
  return {
    id,
    origin: "local",
    scope: "global",
    operation: "upsert",
    description: `upsert global (preference): ${id}`,
    createdAt: "2026-12-17T00:00:00.000Z",
    source: "dream",
    evidence: "dream brief",
    provenance: "model",
    proposalOnly: true,
    execute: async () => ({ content: [{ type: "text", text: "saved" }], details: { ok: true } }),
  };
}

function makeBundle(overrides: Partial<ProposalBundle> = {}): ProposalBundle {
  return {
    version: 1,
    id: "bundle-two",
    projectKey: "project-a",
    summary: "Two related changes",
    reason: "keep both in sync",
    status: "pending",
    source: "dream",
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    evidence: { recordIds: ["capture-1", "capture-2"], note: "observed in two sessions" },
    operations: [
      {
        action: "upsert",
        scope: "global",
        category: "gotcha",
        name: "rule-a",
        description: "first description",
        content: "first body\nline two",
        reason: "first reason",
        baseline: "absent",
      },
      {
        action: "delete",
        scope: "domain",
        domain: "self",
        name: "old-rule",
        reason: "superseded by rule-a",
        baseline: "b".repeat(64),
      },
    ],
    ...overrides,
  };
}

function makeEntry(
  bundle: ProposalBundle,
  state: PendingBundleEntry["state"] = "pending",
): PendingBundleEntry {
  return {
    id: bundle.id,
    bundle,
    state,
    revision: `${bundle.updatedAt}:${bundle.status}`,
  };
}

function makePanel(options: Partial<PendingPanelOptions> = {}): {
  panel: PendingPanel;
  colors: Array<{ color: string; text: string }>;
  confirmBundle: ReturnType<typeof vi.fn>;
  rejectBundle: ReturnType<typeof vi.fn>;
  reject: ReturnType<typeof vi.fn>;
} {
  const colors: Array<{ color: string; text: string }> = [];
  const confirmBundle = vi.fn(async () => ({ ok: true, message: "confirmed" }));
  const rejectBundle = vi.fn(async (_entry: PendingBundleEntry, _rejection?: RejectionInput) => ({
    ok: true,
    message: "rejected",
  }));
  const reject = vi.fn((_item: PendingWrite, _rejection?: RejectionInput) => ({
    ok: true,
    message: "rejected",
  }));
  const panel = new PendingPanel({
    theme: makeTheme(colors),
    keybindings,
    getItems: () => [],
    getBundles: () => [],
    confirm: vi.fn(async () => ({ ok: true, message: "confirmed" })),
    reject,
    confirmBundle,
    rejectBundle,
    refresh: vi.fn(async () => {}),
    onChanged: vi.fn(async () => {}),
    done: vi.fn(),
    visibleRows: 80,
    ...options,
  });
  return { panel, colors, confirmBundle, rejectBundle, reject };
}

describe("PendingPanel card workbench", () => {
  it("renders legacy single items as one-operation cards with full first-screen context", () => {
    const { panel, colors } = makePanel({ getItems: () => [makeLegacy("legacy-1")] });
    const text = panel.render(80).join("\n");
    expect(text).toContain("Pending writes (1)");
    expect(text).toContain("❯ [pending] legacy-1");
    expect(text).toContain("[global]");
    expect(text).toContain("[1 op]");
    expect(text).toContain("1. upsert global:legacy-1");
    expect(text).toContain("diff:");
    expect(text).toContain("Evidence: dream brief");
    expect(text).toContain("[y confirm · r reject] [Enter expand]");
    expect(text).toContain("Single item: ↑↓ move · y confirm · r reject · Enter expand");
    expect(colors.some((entry) => entry.text.includes("[pending]"))).toBe(true);
    expect(colors.some((entry) => entry.text.includes("upsert global:legacy-1"))).toBe(true);
  });

  it("renders a two-operation bundle in one card and confirms only the whole bundle", async () => {
    const bundle = makeBundle();
    const { panel, confirmBundle } = makePanel({ getBundles: () => [makeEntry(bundle)] });
    const collapsed = panel.render(120).join("\n");
    expect(collapsed).toContain("Pending review (1 bundle · 0 pending)");
    expect(collapsed).toContain("❯ [pending] bundle-two Two related changes");
    expect(collapsed).toContain("[2 ops]");
    expect(collapsed).toContain("1. upsert global:rule-a · gotcha");
    expect(collapsed).toContain("2. delete self:old-rule");
    expect(collapsed).toContain("ops 2 · evidence 2 · source dream · whole-bundle");
    expect(collapsed).toContain("Evidence: capture-1, capture-2 · observed in two sessions");
    expect(collapsed).toContain("[y confirm bundle · r reject] [Enter expand]");
    expect(collapsed.match(/bundle-two Two related changes/g)).toHaveLength(1);
    expect(collapsed).not.toContain("Full description (17/200):");

    panel.handleInput("\r");
    const expanded = panel.render(120).join("\n");
    expect(expanded).toContain("Full description (17/200):");
    expect(expanded).toContain("Full content (19/4000):");
    expect(expanded).toContain("Full reason");
    expect(expanded).toContain("superseded by rule-a");
    expect(expanded).toContain("line two");
    expect(expanded).toContain("baseline: absent");

    panel.handleInput("down");
    expect(panel.cursor).toBe(0);
    panel.handleInput("y");
    await flush();
    expect(confirmBundle).toHaveBeenCalledTimes(1);
    expect(confirmBundle.mock.calls[0]?.[0].id).toBe("bundle-two");
  });

  it("degrades cleanly at 60, 80 and 120 columns and keeps dual text+color encoding", () => {
    const bundle = makeBundle();
    const { panel, colors } = makePanel({
      getBundles: () => [makeEntry(bundle, "quarantine")],
    });
    for (const width of [60, 80, 120]) {
      for (const line of panel.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
    const narrow = panel.render(60).join("\n");
    expect(narrow).toContain("[quarantine] bundle-two");
    expect(narrow).toContain("risk: quarantine");
    expect(narrow).toContain("1. upsert global:rule-a");
    expect(narrow).not.toContain("ops 2 · evidence 2");

    const medium = panel.render(80).join("\n");
    expect(medium).toContain("[global]");
    expect(medium).toContain("ops 2 · evidence 2 · source dream · whole-bundle");
    expect(medium).not.toContain("rev 2026-12-17T00:00:00.000Z:pending");

    const wide = panel.render(120).join("\n");
    expect(wide).toContain("rev 2026-12-17T00:00:00.000Z:pending");

    const allowed = new Set(["accent", "border", "warning", "error", "success", "muted"]);
    for (const entry of colors) expect(allowed.has(entry.color)).toBe(true);
    expect(colors.some((entry) => entry.color === "warning" && entry.text === "[quarantine]")).toBe(
      true,
    );
  });

  it("persists an optional rejection code and note through the picker", async () => {
    const legacy = makeLegacy("legacy-1");
    const { panel, reject } = makePanel({ getItems: () => [legacy] });
    panel.handleInput("r");
    const picker = panel.render(120).join("\n");
    expect(picker).toContain("Reject reason (optional)");
    expect(picker).toContain("1. duplicate");
    expect(picker).toContain("0. skip reason (reject without reason)");
    panel.handleInput("2");
    expect(panel.render(120).join("\n")).toContain("Reject reason: not-worth");
    for (const char of "not useful") panel.handleInput(char);
    expect(panel.render(120).join("\n")).toContain("note: not useful");
    panel.handleInput("\r");
    await flush();
    expect(reject).toHaveBeenCalledTimes(1);
    expect(reject.mock.calls[0]?.[0].id).toBe("legacy-1");
    expect(reject.mock.calls[0]?.[1]).toEqual({ code: "not-worth", note: "not useful" });
  });

  it("lets the user reject without a reason and cancels the picker with Esc", async () => {
    const bundle = makeBundle();
    const { panel, rejectBundle } = makePanel({
      getBundles: () => [makeEntry(bundle)],
    });
    panel.handleInput("r");
    panel.handleInput("\x1b");
    await flush();
    expect(rejectBundle).not.toHaveBeenCalled();
    expect(panel.render(120).join("\n")).not.toContain("Reject reason (optional)");
    panel.handleInput("r");
    panel.handleInput("0");
    await flush();
    expect(rejectBundle).toHaveBeenCalledTimes(1);
    expect(rejectBundle.mock.calls[0]?.[1]).toBeUndefined();
  });
});
