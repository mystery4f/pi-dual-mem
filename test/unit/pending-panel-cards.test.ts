/**
 * Unit tests for the vertical card workbench semantics in PendingPanel:
 * legacy single cards, multi-operation bundle cards, width degradation,
 * semantic colors per field plus text dual encoding, detail sections and the
 * optional rejection reason flow.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import type { BundleOperation, ProposalBundle } from "../../src/bundle-store.js";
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

function makeLegacy(id: string): PendingReviewItem {
  const description = `upsert global (preference): ${id}`;
  return {
    id,
    kind: "pending-write",
    shape: "single",
    title: description,
    summary: description,
    state: "pending",
    revision: "2026-12-17T00:00:00.000Z",
    operations: [
      {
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
      },
    ],
    domains: ["global"],
    evidence: { recordIds: [], note: "dream brief" },
    risks: [],
    sourceLabel: "local dream model proposal-only",
    origin: "local",
    source: "dream",
    provenance: "model",
    proposalOnly: true,
    createdAt: "2026-12-17T00:00:00.000Z",
    unreadable: false,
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

function makeEntry(
  bundle: ProposalBundle,
  state: PendingReviewItem["state"] = "pending",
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
    sourceLabel: bundle.source,
    source: bundle.source,
    createdAt: bundle.createdAt,
    updatedAt: bundle.updatedAt,
  };
}

type Controls = Partial<Omit<PendingPanelOptions, "pendingReview">> & {
  items?: readonly PendingReviewItem[];
  confirm?: PendingReview["confirm"];
  reject?: PendingReview["reject"];
};

function makePanel(options: Controls = {}): {
  panel: PendingPanel;
  colors: Array<{ color: string; text: string }>;
  bolded: string[];
  confirm: ReturnType<typeof vi.fn>;
  reject: ReturnType<typeof vi.fn>;
} {
  const colors: Array<{ color: string; text: string }> = [];
  const bolded: string[] = [];
  const items = options.items ?? [];
  const confirm = vi.fn(
    options.confirm ??
      (async (_id: string) => ({
        ok: true,
        message: "confirmed",
      })),
  );
  const reject = vi.fn(
    options.reject ??
      (async (_id: string, _rejection?: RejectionInput) => ({
        ok: true,
        message: "rejected",
      })),
  );
  const pendingReview: PendingReview = {
    reconcile: async () => {},
    refresh: async () => {},
    listItems: (kind) =>
      kind === "pending-write" ? items.filter((item) => item.kind === "pending-write") : items,
    meta: () => undefined,
    summary: () => ({ total: items.length, shared: 0, local: items.length }),
    confirm,
    reject,
  };
  const panel = new PendingPanel({
    theme: makeTheme(colors, bolded),
    keybindings,
    includeHistory: true,
    pendingReview,
    refresh: vi.fn(async () => {}),
    onChanged: vi.fn(async () => {}),
    done: vi.fn(),
    visibleRows: 80,
    now: () => Date.parse("2026-12-17T00:05:00.000Z"),
    ...options,
  });
  return { panel, colors, bolded, confirm, reject };
}

describe("PendingPanel card workbench", () => {
  it("renders legacy single items as compact cards and opens wrapped detail on confirm", () => {
    const { panel, colors, bolded } = makePanel({
      items: [makeLegacy("legacy-1")],
    });
    const lines = panel.render(80);
    const text = lines.join("\n");
    expect(text).toContain("Pending writes");
    expect(text).toContain("1 pending");
    expect(text).toContain("1 single");
    expect(text).toMatch(/❯\s+\[pending\] upsert global \(preference\): legacy-1/);
    expect(text).toContain("[global] upsert legacy-1");
    expect(bolded).toContain("upsert");
    expect(colors).toContainEqual({ color: "syntaxVariable", text: "[global]" });
    expect(colors).toContainEqual({ color: "syntaxString", text: "upsert" });
    expect(text).not.toContain("Full description");
    expect(text).not.toContain("[Enter expand]");
    expect(lines).toHaveLength(6);
    expect(colors).toContainEqual({ color: "muted", text: "[pending]" });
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
    for (const line of panel.render(80)) expect(visibleWidth(line)).toBeLessThanOrEqual(80);
  });

  it("renders a two-operation bundle compactly, lists each operation in detail, and confirms only the whole bundle", async () => {
    const bundle = makeBundle();
    const { panel, confirm } = makePanel({ items: [makeEntry(bundle)] });
    const collapsedLines = panel.render(120);
    const collapsed = collapsedLines.join("\n");
    expect(collapsed).toContain("Pending review");
    expect(collapsed).toContain("1 pending");
    expect(collapsed).toContain("1 bundle");
    expect(collapsed).toMatch(/❯\s+\[pending\] Two related changes/);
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
    expect(firstPage).toContain("created    2026-12-17 00:00 UTC · updated 2026-12-17 00:00 UTC");
    expect(firstPage).toContain("── Reason");
    expect(firstPage).toContain("keep both in sync");
    expect(firstPage).toContain("── Evidence");
    expect(firstPage).toContain("capture-1, capture-2");
    expect(firstPage).toContain("observed in two sessions");
    expect(firstPage).toContain("── Operations (2 · atomic)");
    expect(firstPage).toContain("1. [global] upsert rule-a · gotcha");
    expect(firstPage).toContain("diff +2 / -0 (+2/-0 lines) · baseline absent");
    expect(firstPage).not.toContain("domain ?");

    panel.handleInput("pagedown");
    const nextPage = panel.render(120).join("\n");
    expect(nextPage).toContain("first description");
    expect(nextPage).toContain("description (17/200)");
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
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toBe("bundle-two");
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
    const { panel, colors } = makePanel({ items: [makeEntry(bundle)] });
    const list = panel.render(120).join("\n");
    expect(list).toContain("[global] delete rule-a (+1)");
    expect(colors).toContainEqual({ color: "error", text: "delete" });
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
    const { panel, colors, bolded } = makePanel({ items: [makeEntry(bundle)] });
    const list = panel.render(120).join("\n");
    expect(list).toContain("[pi-plugin] upsert domain-rule · convention");
    expect(bolded).toContain("upsert");
    expect(colors).toContainEqual({ color: "syntaxVariable", text: "[pi-plugin]" });
    expect(colors).toContainEqual({ color: "syntaxString", text: "upsert" });
    panel.handleInput("\r");
    const detail = panel.render(120).join("\n");
    expect(detail).toContain("1. [pi-plugin] upsert domain-rule · convention");
    expect(detail).toContain("domain pi-plugin · diff ");
    expect(detail).not.toContain("domain ?");
  });

  it("degrades cleanly at 60, 80 and 120 columns and keeps dual text+color encoding", () => {
    const bundle = makeBundle();
    const { panel, colors } = makePanel({
      items: [makeEntry(bundle, "quarantine")],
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

    const palette = new Set(colors.map((entry) => entry.color));
    expect(palette.has("syntaxVariable")).toBe(true);
    expect(palette.has("syntaxString")).toBe(true);
    expect(palette.has("warning")).toBe(true);
    expect(colors).toContainEqual({ color: "warning", text: "[quarantine]" });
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
    const { panel } = makePanel({ items: [makeEntry(bundle)] });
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
    const item: PendingReviewItem = {
      id: "review-1",
      kind: "review-item",
      shape: "bundle",
      title: "Decided bundle",
      summary: "summary text",
      state: "rejected",
      revision: "r1",
      sourceLabel: "dream",
      sourceMeta: "model-x openai run-7",
      source: "dream",
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:00:00.000Z",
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
          target: "global:rule-1",
          scope: "global",
          name: "rule-1",
          description: "desc",
          content: "body",
          baseline: "absent",
          diffSummary: "+1 / -0",
          added: 1,
          removed: 0,
        },
      ],
      domains: ["global"],
      risks: [],
    };
    const { panel } = makePanel({ items: [item] });
    const list = panel.render(120).join("\n");
    expect(list).toContain("[rejected] Decided bundle");
    expect(list).toContain("dream · 5m");
    expect(list).not.toContain("1. [global] upsert");
    panel.handleInput("\r");
    const detail = panel.render(120).join("\n");
    expect(detail).toContain("source dream model-x openai run-7");
    expect(detail).toContain("── Operations (1 · atomic)");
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
    const { panel, reject } = makePanel({ items: [legacy] });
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
    expect(reject.mock.calls[0]?.[0]).toBe("legacy-1");
    expect(reject.mock.calls[0]?.[1]).toEqual({ code: "not-worth", note: "not useful" });
  });

  it("lets the user reject without a reason and cancels the picker with Esc", async () => {
    const bundle = makeBundle();
    const { panel, reject } = makePanel({
      items: [makeEntry(bundle)],
    });
    panel.handleInput("r");
    panel.handleInput("\x1b");
    await flush();
    expect(reject).not.toHaveBeenCalled();
    expect(panel.render(120).join("\n")).not.toContain("Reject reason (optional)");
    panel.handleInput("r");
    panel.handleInput("0");
    await flush();
    expect(reject).toHaveBeenCalledTimes(1);
    expect(reject.mock.calls[0]?.[1]).toBeUndefined();
  });
});
