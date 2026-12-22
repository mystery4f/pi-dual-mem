/**
 * Unit tests for the vertical card workbench semantics in PendingPanel:
 * legacy single cards, multi-operation bundle cards, width degradation,
 * a single accent highlight with text dual encoding, detail sections and the
 * optional rejection reason flow.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import type { ProposalBundle } from "../../src/bundle-store.js";
import type { PendingWrite } from "../../src/pending.js";
import type { PendingBundleEntry } from "../../src/pending-bundles.js";
import type { RejectionInput, ReviewItem } from "../../src/review-store.js";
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
      "tui.select.pageUp": ["pageup"],
      "tui.select.pageDown": ["pagedown"],
    };
    return (bindings[binding] ?? []).includes(data);
  },
};

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeTheme(colors: Array<{ color: string; text: string }>, bolded: string[] = []): Theme {
  return {
    fg: (color: string, text: string) => {
      colors.push({ color, text });
      return text;
    },
    bold: (text: string) => {
      bolded.push(text);
      return text;
    },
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
  bolded: string[];
  confirmBundle: ReturnType<typeof vi.fn>;
  rejectBundle: ReturnType<typeof vi.fn>;
  reject: ReturnType<typeof vi.fn>;
} {
  const colors: Array<{ color: string; text: string }> = [];
  const bolded: string[] = [];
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
    theme: makeTheme(colors, bolded),
    keybindings,
    includeHistory: true,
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
    now: () => Date.parse("2026-12-17T00:05:00.000Z"),
    ...options,
  });
  return { panel, colors, bolded, confirmBundle, rejectBundle, reject };
}

describe("PendingPanel card workbench", () => {
  it("renders legacy single items as compact cards and opens wrapped detail on confirm", () => {
    const { panel, colors, bolded } = makePanel({
      getItems: () => [makeLegacy("legacy-1")],
    });
    const lines = panel.render(80);
    const text = lines.join("\n");
    expect(text).toContain("Pending writes");
    expect(text).toContain("1 pending");
    expect(text).toContain("1 single");
    expect(text).toContain("❯ [pending] upsert global (preference): legacy-1");
    expect(text).toContain("[global] upsert legacy-1");
    expect(bolded).toContain("upsert");
    expect(colors).toContainEqual({ color: "accent", text: "[global]" });
    expect(colors).toContainEqual({ color: "accent", text: "upsert" });
    expect(text).not.toContain("Full description");
    expect(text).not.toContain("[Enter expand]");
    expect(lines).toHaveLength(6);
    expect(colors).toContainEqual({ color: "accent", text: "[pending]" });
    expect(colors.some((entry) => entry.color === "accent" && entry.text === "❯")).toBe(true);
    expect(bolded).toContain("upsert global (preference): legacy-1");

    panel.handleInput("\r");
    const detail = panel.render(80).join("\n");
    expect(panel.mode).toBe("detail");
    expect(panel.detailCardKey).toBe("single:legacy-1");
    expect(detail).toContain("── Summary");
    expect(detail).toMatch(/id\s+legacy-1/);
    expect(detail).toContain("single · source local dream model proposal-only");
    expect(detail).toContain("y confirm item · r reject item");
    expect(detail).toContain("── Evidence");
    expect(detail).toContain("dream brief");
    expect(detail).toContain("── Operations (1)");
    expect(detail).toContain("1. [global] upsert legacy-1");
    expect(detail).not.toContain("domain ?");
    expect(detail).toContain("pending write");
    expect(detail).toContain("baseline unknown");
    expect(detail).toContain("Esc back");
    expect(detail).not.toContain("Space mark");
    expect(detail).not.toContain("Space mark");
    for (const line of panel.render(80)) expect(visibleWidth(line)).toBeLessThanOrEqual(80);
  });

  it("renders a two-operation bundle compactly, lists each operation in detail, and confirms only the whole bundle", async () => {
    const bundle = makeBundle();
    const { panel, confirmBundle } = makePanel({ getBundles: () => [makeEntry(bundle)] });
    const collapsedLines = panel.render(120);
    const collapsed = collapsedLines.join("\n");
    expect(collapsed).toContain("Pending review");
    expect(collapsed).toContain("1 pending");
    expect(collapsed).toContain("1 bundle");
    expect(collapsed).toContain("❯ [pending] Two related changes");
    expect(collapsed).toContain("[global] upsert rule-a (+1)");
    expect(collapsed).toContain("gotcha");
    expect(collapsed).not.toContain("first body");
    expect(collapsed).not.toContain("keep both in sync");
    expect(collapsedLines).toHaveLength(5);

    panel.handleInput("\r");
    panel.handleInput("\r");
    const firstPage = panel.render(120).join("\n");
    expect(panel.mode).toBe("detail");
    expect(firstPage).toContain("── Summary");
    expect(firstPage).toContain("Two related changes");
    expect(firstPage).toContain(
      "created    created 2026-12-17 00:00 UTC · updated 2026-12-17 00:00 UTC",
    );
    expect(firstPage).toContain("── Reason");
    expect(firstPage).toContain("keep both in sync");
    expect(firstPage).toContain("── Evidence");
    expect(firstPage).toContain("capture-1, capture-2");
    expect(firstPage).toContain("observed in two sessions");
    expect(firstPage).toContain("── Operations (2)");
    expect(firstPage).toContain("1. [global] upsert rule-a · gotcha");
    expect(firstPage).toContain("diff +2 / -0 (+2/-0 lines) · baseline absent");
    expect(firstPage).not.toContain("domain ?");
    expect(firstPage).toContain("description (17/200)");

    panel.handleInput("pagedown");
    const nextPage = panel.render(120).join("\n");
    expect(nextPage).toContain("first description");
    expect(nextPage).toContain("first body");
    expect(nextPage).toContain("line two");
    expect(nextPage).toContain("content (19/4000)");
    expect(nextPage).toContain("2. [self] delete old-rule");
    expect(nextPage).toContain("superseded by rule-a");

    panel.handleInput("\x1b");
    expect(panel.mode).toBe("list");
    panel.handleInput("down");
    expect(panel.cursor).toBe(0);
    panel.handleInput("y");
    await flush();
    expect(confirmBundle).toHaveBeenCalledTimes(1);
    expect(confirmBundle.mock.calls[0]?.[0].id).toBe("bundle-two");
  });

  it("keeps a move bundle's delete and upsert operations visible in list and detail", () => {
    const bundle = makeBundle({
      id: "move-bundle",
      summary: "Move rule between scopes",
      operations: [
        {
          action: "delete",
          scope: "global",
          name: "rule-a",
          reason: "move",
          baseline: "a".repeat(64),
        },
        {
          action: "upsert",
          scope: "domain",
          domain: "self",
          category: "convention",
          name: "rule-a",
          description: "rule-a moved",
          content: "new body",
          baseline: "absent",
        },
      ],
    });
    const { panel, colors } = makePanel({ getBundles: () => [makeEntry(bundle)] });
    const list = panel.render(120).join("\n");
    expect(list).toContain("[global] delete rule-a (+1)");
    expect(colors).toContainEqual({ color: "accent", text: "delete" });
    expect(list).toContain("pending");
    panel.handleInput("\r");
    const detail = panel.render(120).join("\n");
    expect(detail).toContain("1. [global] delete rule-a");
    expect(detail).toContain("+0 / -1 (+0/-1 lines)");
    panel.handleInput("pagedown");
    const rest = panel.render(120).join("\n");
    expect(rest).toContain("2. [self] upsert rule-a");
    expect(rest).toContain("new body");
    expect(rest).toContain("rule-a moved");
  });

  it("shows the domain badge and bold action for a domain-scoped operation", () => {
    const bundle = makeBundle({
      id: "domain-bundle",
      summary: "Domain scoped change",
      operations: [
        {
          action: "upsert",
          scope: "domain",
          domain: "pi-plugin",
          category: "convention",
          name: "domain-rule",
          description: "domain description",
          content: "domain body",
          baseline: "absent",
        },
      ],
    });
    const { panel, colors, bolded } = makePanel({ getBundles: () => [makeEntry(bundle)] });
    const list = panel.render(120).join("\n");
    expect(list).toContain("[pi-plugin] upsert domain-rule · convention");
    expect(bolded).toContain("upsert");
    expect(colors).toContainEqual({ color: "accent", text: "[pi-plugin]" });
    expect(colors).toContainEqual({ color: "accent", text: "upsert" });
    panel.handleInput("\r");
    const detail = panel.render(120).join("\n");
    expect(detail).toContain("1. [pi-plugin] upsert domain-rule · convention");
    expect(detail).toContain("domain pi-plugin · diff ");
    expect(detail).not.toContain("domain ?");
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
    expect(narrow).toContain("[quarantine] Two related changes");
    expect(narrow).toContain("1 quarantine");
    expect(narrow).toContain("[global] upsert rule-a (+1) · gotcha");

    panel.handleInput("\r");
    for (const width of [40, 60, 80, 120]) {
      for (const line of panel.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
    const detail = panel.render(120).join("\n");
    expect(detail).toContain("── Risks & quarantine");
    panel.handleInput("pagedown");
    expect(panel.render(120).join("\n")).toContain("baseline absent");

    expect(new Set(colors.map((entry) => entry.color))).toEqual(new Set(["accent"]));
    expect(colors).toContainEqual({ color: "accent", text: "[quarantine]" });
  });

  it("sanitizes control sequences in card fields and keeps explicit newlines in detail", () => {
    const bundle = makeBundle({
      id: "bundle-ctl",
      summary: "Title \u001b[31mred\u001b[0m\nnext line",
      reason: "reason \u0007 bell\nsecond line",
      operations: [
        {
          action: "upsert",
          scope: "global",
          category: "gotcha",
          name: "rule-ctl",
          description: "desc \u001b[2Jclear\nkept line",
          content: "body\u0000with\u0007controls",
          baseline: "absent",
        },
      ],
    });
    const { panel } = makePanel({ getBundles: () => [makeEntry(bundle)] });
    const list = panel.render(100).join("\n");
    expect(list).not.toContain("\u001b");
    expect(list).not.toContain("\u0007");
    expect(list).toContain("Title red next line");

    panel.handleInput("\r");
    const detail = panel.render(100).join("\n");
    expect(detail).not.toContain("\u001b");
    expect(detail).not.toContain("\u0007");
    expect(detail).toContain("second line");
    panel.handleInput("pagedown");
    const rest = panel.render(100).join("\n");
    expect(rest).not.toContain("\u001b");
    expect(rest).not.toContain("\u0000");
    expect(rest).not.toContain("\u0007");
    expect(rest).toContain("kept line");
  });

  it("renders review decision details and operation range counts", async () => {
    const item: ReviewItem = {
      schema: 2,
      id: "review-1",
      projectKey: "project-a",
      kind: "bundle",
      revision: "r1",
      signature: "sig-1",
      title: "Decided bundle",
      summary: "summary text",
      source: { kind: "dream", model: "model-x", provider: "openai", runId: "run-7" },
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:00:00.000Z",
      status: "rejected",
      decision: {
        outcome: "rejected",
        code: "not-worth",
        note: "too vague",
        at: "2026-12-17T00:02:00.000Z",
        by: "user",
      },
      operations: [
        {
          action: "upsert",
          scope: "global",
          name: "rule-1",
          description: "desc",
          content: "body",
          baseline: "absent",
          diff: { added: 1, removed: 0, summary: "new content" },
        },
      ],
    };
    const { panel } = makePanel({ getReviewItems: () => [item] });
    const list = panel.render(120).join("\n");
    expect(list).toContain("[rejected] Decided bundle");
    expect(list).toContain("dream · 5m");
    expect(list).not.toContain("1. [global] upsert");
    panel.handleInput("\r");
    const detail = panel.render(120).join("\n");
    expect(detail).toContain("source dream model-x openai run-7");
    expect(detail).toContain("── Operations (1)");
    expect(detail).toContain("1. [global] upsert rule-1");
    expect(detail).toContain("+1 / -0 (+1/-0 lines)");
    expect(detail).toContain("read-only (rejected)");
    panel.handleInput("pagedown");
    const decision = panel.render(120).join("\n");
    expect(decision).toContain("── Decision");
    expect(decision).toContain("rejected · by user · code not-worth");
    expect(decision).toContain("too vague");
    panel.handleInput("y");
    await flush();
    expect(panel.resultMessage).toContain("already rejected");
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
    const noteStep = panel.render(120).join("\n");
    expect(noteStep).toContain("Reject reason: not-worth");
    expect(noteStep).toContain("Esc confirm");
    expect(noteStep).not.toContain("Esc skip note");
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
