/**
 * Behaviour tests for ADR-0076: centred overlay workbench with distinct colour
 * roles, aligned scope/action columns, separated current vs batch keys, and `/`
 * filtering, while preserving whole-bundle transaction boundaries.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import type {
  PendingReview,
  PendingReviewItem,
  PendingReviewOperation,
} from "../../src/pending-review.js";
import type { RejectionInput } from "../../src/review-store.js";
import { PendingPanel } from "../../src/ui/pending-panel.js";

const ESC = "\u001b";
const ANSI_BY_TOKEN: Record<string, number> = {
  accent: 35,
  syntaxVariable: 36,
  mdLink: 94,
  syntaxString: 33,
  warning: 93,
  error: 31,
  success: 32,
  muted: 90,
  dim: 2,
  borderMuted: 37,
  text: 97,
};

const OVERLAY_BG = "toolPendingBg";

const keybindings = {
  matches(data: string, binding: string): boolean {
    const bindings: Record<string, readonly string[]> = {
      "tui.select.up": ["up", "\x1b[A"],
      "tui.select.down": ["down", "\x1b[B"],
      "tui.select.confirm": ["enter", "\r", "\n"],
      "tui.select.cancel": ["escape", "\x1b"],
      "tui.select.pageUp": ["pageup", "\x1b[5~"],
      "tui.select.pageDown": ["pagedown", "\x1b[6~"],
    };
    return (bindings[binding] ?? []).includes(data);
  },
};

function makeAnsiTheme(options: { missing?: readonly string[] } = {}): Theme {
  const missing = new Set(options.missing ?? []);
  return {
    fg: (color: string, text: string) => {
      if (missing.has(color)) throw new Error(`Unknown theme color: ${color}`);
      const code = ANSI_BY_TOKEN[color];
      if (code === undefined) throw new Error(`Unknown theme color: ${color}`);
      return `\u001b[${code}m${text}\u001b[0m`;
    },
    bold: (text: string) => `\u001b[1m${text}\u001b[0m`,
    bg: (color: string, text: string) => {
      if (color !== OVERLAY_BG || missing.has(color))
        throw new Error(`Unknown theme color: ${color}`);
      return `\u001b[44m${text}\u001b[0m`;
    },
  } as unknown as Theme;
}

function op(overrides: Partial<PendingReviewOperation> = {}): PendingReviewOperation {
  const name = overrides.name ?? "rule-a";
  const action = overrides.action ?? "upsert";
  const scope = overrides.scope ?? "global";
  return {
    action,
    target: `${scope}:${name}`,
    scope,
    name,
    description: `desc ${name}`,
    ...(action === "upsert" ? { content: `body ${name}` } : {}),
    baseline: "absent",
    diffSummary: "+1 / -0",
    added: 1,
    removed: 0,
    ...overrides,
  };
}

function item(
  id: string,
  title: string,
  options: Partial<PendingReviewItem> & { operation?: Partial<PendingReviewOperation> } = {},
): PendingReviewItem {
  const { operation, ...rest } = options;
  const firstOp = op({ name: id, ...operation });
  return {
    id,
    kind: "review-item",
    shape: "single",
    title,
    summary: title,
    state: "pending",
    revision: `rev-${id}`,
    operations: [firstOp],
    domains: [firstOp.scope],
    risks: [],
    sourceLabel: "dream",
    source: "dream",
    createdAt: "2026-12-17T00:00:00.000Z",
    ...rest,
  };
}

function bundleItem(
  id: string,
  title: string,
  options: Partial<PendingReviewItem> = {},
): PendingReviewItem {
  return item(id, title, {
    kind: "bundle",
    shape: "bundle",
    operations: [
      op({ action: "upsert", scope: "global", name: `${id}-new`, category: "gotcha" }),
      op({
        action: "delete",
        scope: "pi-plugin",
        name: `${id}-old`,
        category: undefined,
      }),
    ],
    domains: ["global", "pi-plugin"],
    ...options,
  });
}

type Controls = Partial<ConstructorParameters<typeof PendingPanel>[0]> & {
  items?: readonly PendingReviewItem[];
};

function makePanel(controls: Controls = {}) {
  let store = [...(controls.items ?? [])];
  const { items: _items, pendingReview: customReview, ...rest } = controls;
  const defaultConfirm = vi.fn(async (id: string) => {
    store = store.filter((entry) => entry.id !== id);
    return { ok: true, message: `Confirmed ${id}` };
  });
  const defaultReject = vi.fn(async (id: string, _rejection?: RejectionInput) => {
    store = store.filter((entry) => entry.id !== id);
    return { ok: true, message: `Rejected ${id}` };
  });
  const pendingReview: PendingReview =
    customReview ??
    ({
      reconcile: async () => {},
      refresh: async () => {},
      listItems: (kind) =>
        kind === "pending-write"
          ? store.filter((entry) => entry.kind === "pending-write")
          : [...store],
      meta: () => undefined,
      summary: () => ({
        total: store.length,
        shared: store.filter((entry) => entry.kind !== "pending-write").length,
        local: store.filter((entry) => entry.kind === "pending-write").length,
      }),
      confirm: defaultConfirm,
      reject: defaultReject,
    } satisfies PendingReview);
  const panel = new PendingPanel({
    theme: makeAnsiTheme(),
    keybindings,
    pendingReview,
    done: vi.fn(),
    now: () => Date.parse("2026-12-17T00:05:00.000Z"),
    ...rest,
  });
  return {
    panel,
    confirm: vi.mocked(pendingReview.confirm),
    reject: vi.mocked(pendingReview.reject),
  };
}

function plainLines(panel: PendingPanel, width = 120): string[] {
  return panel.render(width).map((line) => stripTerminalSequences(line));
}

function plainText(panel: PendingPanel, width = 120): string {
  return plainLines(panel, width).join("\n");
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("PendingPanel colour roles and column alignment", () => {
  it("colours scope, upsert, delete and category with distinct tokens and keeps title off accent", () => {
    const panel = makePanel({
      items: [
        item("a1", "更新缓存策略", {
          operation: { scope: "linux-desktop", action: "upsert", category: "gotcha" },
        }),
        bundleItem("b1", "迁移规则到领域", {
          operations: [
            op({ scope: "global", action: "delete", name: "old-rule" }),
            op({ scope: "self", action: "upsert", name: "new-rule", category: "workflow" }),
          ],
        }),
      ],
    }).panel;

    const raw = panel.render(120).join("\n");
    const text = stripTerminalSequences(raw);

    // Scope badge carries syntaxVariable cyan and nothing else on line 2 before it.
    expect(raw).toContain(`${ESC}[36m[linux-desktop]${ESC}[0m`);
    expect(raw).toContain(`${ESC}[36m[global]${ESC}[0m`);
    // upsert action uses syntaxString + inner bold; delete uses error + inner bold.
    expect(raw).toContain(`${ESC}[33m${ESC}[1mupsert${ESC}[0m${ESC}[0m`);
    expect(raw).toContain(`${ESC}[31m${ESC}[1mdelete${ESC}[0m${ESC}[0m`);
    // Category is muted, never accent or syntaxVariable.
    expect(raw).toContain(`· ${ESC}[90mgotcha${ESC}[0m`);
    // [pending] badge is muted, so it does not compete with scope badges.
    expect(raw).toContain(`${ESC}[90m[pending]${ESC}[0m`);
    // Focused title is bold but NOT wrapped in accent fg.
    expect(raw).toContain(`${ESC}[1m更新缓存策略${ESC}[0m`);
    expect(raw).not.toContain(`${ESC}[35m${ESC}[1m更新缓存策略`);
    // Frame is borderMuted (37), not bare white.
    for (const ch of ["╭", "│", "╰"]) expect(raw).toContain(`${ESC}[37m${ch}`);

    // Column alignment: line 2 starts with `[scope]` on every row and `upsert`/`delete` start at the same column.
    const lines = text.split("\n");
    const scopeRows = lines.filter((line) => /\[(linux-desktop|global)\]/.test(line));
    expect(scopeRows).toHaveLength(2);
    for (const line of scopeRows) {
      expect(line.startsWith("│    [")).toBe(true);
    }
    const actionCols = scopeRows.map((line) => line.search(/\b(upsert|delete)\b/));
    expect(actionCols[0]).toBe(actionCols[1]);
  });

  it("keeps scope in the leftmost fixed column even when stateDetail and risks are long", () => {
    const { panel } = makePanel({
      items: [
        item("normal", "普通标题", { operation: { scope: "self" } }),
        item("long-risk", "有风险说明的标题", {
          operation: { scope: "global" },
          state: "quarantine",
          stateDetail: "Quarantine rule secret-assignment with a very long explanation",
          risks: ["quarantine", "secret-assignment"],
        }),
      ],
    });
    const lines = plainLines(panel, 120).filter(
      (line) => line.startsWith("│    [self]") || line.startsWith("│    [global]"),
    );
    expect(lines).toHaveLength(2);
    // stateDetail / risks never precede the scope badge on line 2.
    expect(lines[1]).not.toMatch(/^│\s+Quarantine/);
    expect(lines[1]).toContain("[global] upsert");
    for (const width of [40, 56, 80, 120, 160]) {
      for (const line of panel.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it("falls back to mdLink and warning when a custom theme omits syntaxVariable and syntaxString", () => {
    const { panel } = makePanel({
      items: [item("a1", "回退测试", { operation: { scope: "domain", action: "upsert" } })],
    });
    const fallbackTheme = makeAnsiTheme({ missing: ["syntaxVariable", "syntaxString"] });
    const themed = new PendingPanel({
      theme: fallbackTheme,
      keybindings,
      pendingReview: {
        reconcile: async () => {},
        refresh: async () => {},
        listItems: () => [
          item("a1", "回退测试", { operation: { scope: "domain", action: "upsert" } }),
        ],
        meta: () => undefined,
        summary: () => ({ total: 1, shared: 1, local: 0 }),
        confirm: async () => ({ ok: true, message: "ok" }),
        reject: async () => ({ ok: true, message: "ok" }),
      },
      done: () => {},
    });
    expect(panel.isFinished).toBe(false);
    const raw = themed.render(120).join("\n");
    expect(raw).toContain(`${ESC}[94m[domain]${ESC}[0m`);
    expect(raw).toContain(`${ESC}[93m${ESC}[1mupsert${ESC}[0m${ESC}[0m`);
  });

  it("draws a divider between stacked cards and none after the last one", () => {
    const { panel } = makePanel({
      items: [
        item("a1", "第一条", { operation: { scope: "self", action: "upsert" } }),
        item("a2", "第二条", { operation: { scope: "self", action: "upsert" } }),
        item("a3", "第三条", { operation: { scope: "self", action: "upsert" } }),
      ],
    });
    const lines = plainLines(panel, 120);
    const isDivider = (line: string) => /^│\s*─{3,}\s*│$/.test(line);
    const indexes = lines
      .map((line, index) => (isDivider(line) ? index : -1))
      .filter((i) => i >= 0);
    // one divider per gap between three cards; none before the first card or after the last one
    expect(indexes).toHaveLength(2);
    for (const index of indexes) {
      expect(lines[index - 1]).toContain("upsert");
      expect(lines[index + 1]).toMatch(/^│\s+\[pending\]/);
    }
  });

  it("paints a solid background on every row only when mounted as an overlay", () => {
    const items = [item("a1", "底色测试", { operation: { scope: "global", action: "upsert" } })];

    const overlay = new PendingPanel({
      theme: makeAnsiTheme(),
      keybindings,
      pendingReview: {
        reconcile: async () => {},
        refresh: async () => {},
        listItems: () => items,
        meta: () => undefined,
        summary: () => ({ total: 1, shared: 0, local: 1 }),
        confirm: async () => ({ ok: true, message: "ok" }),
        reject: async () => ({ ok: true, message: "ok" }),
      },
      done: () => {},
      overlay: true,
    });
    for (const line of overlay.render(80)) {
      // Every row starts from a clean foreground so the previous row's colour cannot leak in.
      expect(line.startsWith(`${ESC}[44m${ESC}[39m`)).toBe(true);
      expect(line.endsWith(`${ESC}[0m`)).toBe(true);
    }
    expect(makePanel({ items }).panel.render(80).join("\n")).not.toContain(`${ESC}[44m`);
  });

  it("renders plain rows instead of crashing when the theme lacks the overlay background token", () => {
    const items = [item("a2", "缺底色测试", { operation: { scope: "global", action: "upsert" } })];

    const { panel } = makePanel({
      items,
      theme: makeAnsiTheme({ missing: [OVERLAY_BG] }),
      overlay: true,
    });

    const lines = panel.render(80);

    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line.startsWith(`${ESC}[44m`)).toBe(false);
  });

  it("renders empty-operation unreadable items without crashing and colours banners", async () => {
    const unreadable: PendingReviewItem = {
      id: "bad",
      kind: "bundle",
      shape: "bundle",
      title: "(unreadable bundle)",
      summary: "(unreadable bundle)",
      state: "invalid",
      stateDetail: "bad.json: Invalid JSON",
      revision: "r1",
      operations: [],
      domains: [],
      risks: [],
      sourceLabel: "bundle",
      unreadable: true,
    };
    const { panel } = makePanel({ items: [unreadable, item("ok-1", "正常条目")] });
    expect(plainText(panel, 100)).toContain("bad.json: Invalid JSON");
    // Invalid badge uses error colour.
    expect(panel.render(100).join("\n")).toContain(`${ESC}[31m[invalid]${ESC}[0m`);
    // Confirming invalid item is blocked -> error result banner.
    panel.handleInput("y");
    await flush();
    expect(panel.resultOk).toBe(false);
    expect(panel.render(120).join("\n")).toContain(`${ESC}[31mResult:`);
  });
});

describe("PendingPanel unified current vs batch keys and transactions", () => {
  it("y confirms only the focused item even when other items are marked", async () => {
    const { panel, confirm } = makePanel({
      items: [item("s1", "第一条"), item("s2", "第二条"), item("s3", "第三条")],
    });
    // Mark s1 and s3.
    panel.handleInput(" ");
    panel.handleInput("down");
    panel.handleInput("down");
    panel.handleInput(" ");
    expect(panel.selectedIds).toEqual(["s1", "s3"]);
    // Move cursor to s2 (which is NOT marked) and press y.
    panel.handleInput("up");
    panel.handleInput("y");
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toBe("s2");
    expect(panel.selectedIds).toEqual(["s1", "s3"]);
  });

  it("Space marks bundles as a whole unit, c confirms marked bundles via one call each, and hints group current vs marked", async () => {
    const { panel, confirm } = makePanel({
      items: [bundleItem("b1", "事务组一"), bundleItem("b2", "事务组二"), item("s1", "单条一")],
    });
    panel.handleInput(" ");
    panel.handleInput("j");
    panel.handleInput(" ");
    expect(panel.selectedIds).toEqual(["b1", "b2"]);
    const text = plainText(panel, 140);
    // Grouped footer separates current-item and batch groups with a divider.
    expect(text).toContain("current");
    expect(text).toContain("marked");
    expect(text).toMatch(/current.*│.*marked|marked.*│.*current/);
    expect(text).not.toContain("y confirm bundle · r reject");

    // Pressing y with marked bundles only confirms focused b2 — never b1 or partial ops.
    panel.handleInput("y");
    await flush();
    expect(confirm.mock.calls.map((call) => call[0])).toEqual(["b2"]);
    expect(panel.selectedIds).toEqual(["b1"]);

    // Re-mark all visible with a, then c confirms marked visible cards.
    panel.handleInput("a");
    panel.handleInput("c");
    await flush();
    // b2 already applied, so marked visible cards confirmed once each by id.
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(panel.isFinished).toBe(true);
  });

  it("x rejects visible marked bundles without opening the reason picker, while r rejects only current with code+note", async () => {
    const { panel, reject } = makePanel({
      items: [bundleItem("b1", "整组拒绝"), item("s1", "单条拒绝")],
    });
    panel.handleInput(" ");
    panel.handleInput("x");
    await flush();
    expect(reject).toHaveBeenCalledTimes(1);
    expect(reject.mock.calls[0]?.[0]).toBe("b1");
    expect(reject.mock.calls[0]?.[1]).toBeUndefined();
    expect(plainText(panel)).not.toContain("Reject reason (optional)");

    // Remaining s1: r opens picker, code 2 (not-worth) + note then Enter.
    panel.handleInput("r");
    expect(reject).toHaveBeenCalledTimes(1);
    panel.handleInput("2");
    for (const ch of "重复") panel.handleInput(ch);
    panel.handleInput("\r");
    await flush();
    expect(reject).toHaveBeenCalledTimes(2);
    expect(reject.mock.calls[1]?.[0]).toBe("s1");
    expect(reject.mock.calls[1]?.[1]).toEqual({ code: "not-worth", note: "重复" });
  });

  it("does not close on batch partial failure and shows error summary", async () => {
    const initial = [item("s1", "会成功"), item("s2", "会冲突"), item("s3", "也会成功")];
    let remaining = initial;
    const confirm = vi.fn(async (id: string) => {
      if (id === "s2")
        return { ok: false, state: "conflict" as const, message: "baseline changed" };
      remaining = remaining.filter((entry) => entry.id !== id);
      return { ok: true, message: `ok ${id}` };
    });
    const { panel } = makePanel({
      items: initial,
      pendingReview: {
        reconcile: async () => {},
        refresh: async () => {},
        listItems: () => remaining,
        meta: () => undefined,
        summary: () => ({ total: 1, shared: 1, local: 0 }),
        confirm,
        reject: async () => ({ ok: true, message: "r" }),
      },
    });
    panel.handleInput("a");
    panel.handleInput("c");
    await flush();
    expect(confirm.mock.calls.map((call) => call[0])).toEqual(["s1", "s2", "s3"]);
    expect(panel.isFinished).toBe(false);
    expect(panel.resultOk).toBe(false);
    expect(panel.resultMessage).toContain("baseline changed");
    expect(plainText(panel)).toContain("会冲突");
    expect(panel.render(120).join("\n")).toContain(`${ESC}[31mResult:`);
  });

  it("detail view y confirms the whole bundle even with multiple operations", async () => {
    const { panel, confirm } = makePanel({
      items: [bundleItem("b1", "详情确认"), bundleItem("b2", "其他待办")],
    });
    panel.handleInput("\r");
    expect(panel.mode).toBe("detail");
    expect(plainText(panel)).toContain("atomic");
    panel.handleInput("y");
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toBe("b1");
    // b2 is still pending (unfiltered), so panel stays open.
    expect(panel.isFinished).toBe(false);
    expect(panel.mode).toBe("list");
  });
});

describe("PendingPanel / filter and Esc layering", () => {
  it("filters live by scope, action, category and title case-insensitively", () => {
    const { panel } = makePanel({
      items: [
        item("g1", "全局偏好设置", { operation: { scope: "global", category: "preference" } }),
        item("p1", "桌面环境修复", {
          operation: { scope: "linux-desktop", category: "gotcha" },
        }),
        item("t1", "网络代理规则", { operation: { scope: "self", category: "workflow" } }),
      ],
    });
    expect(plainText(panel, 140)).toContain("3 pending");

    panel.handleInput("/");
    expect(plainText(panel, 140)).toContain("Filter:");
    // Typing q and Space inside filter input must not close or mark anything.
    for (const ch of "q ") panel.handleInput(ch);
    expect(panel.isFinished).toBe(false);
    expect(panel.selectedIds).toEqual([]);
    panel.handleInput("\x15"); // Ctrl+U clears input query
    for (const ch of "LINUX-DESKTOP") panel.handleInput(ch);
    expect(panel.selectedIds).toEqual([]);
    panel.handleInput("\r"); // Enter commits filter

    const filtered = plainText(panel, 140);
    expect(filtered).toContain("桌面环境修复");
    expect(filtered).not.toContain("全局偏好设置");
    expect(filtered).not.toContain("网络代理规则");
    expect(filtered).toContain("Filter: LINUX-DESKTOP (1/3)");

    // Esc in list clears filter first without closing the panel.
    panel.handleInput("\x1b");
    expect(panel.isFinished).toBe(false);
    expect(plainText(panel, 140)).toContain("全局偏好设置");
    // Second Esc closes the overlay.
    panel.handleInput("\x1b");
    expect(panel.isFinished).toBe(true);
  });

  it("Esc inside filter input cancels typing and restores the previous filter", () => {
    const { panel } = makePanel({
      items: [item("g1", "Alpha rule"), item("g2", "Beta rule")],
    });
    panel.handleInput("/");
    for (const ch of "Alpha") panel.handleInput(ch);
    panel.handleInput("\r");
    expect(plainText(panel)).toContain("Alpha rule");
    expect(plainText(panel)).not.toContain("Beta rule");

    panel.handleInput("/");
    panel.handleInput("\x7f"); // backspace -> Alph
    for (const ch of "zeta") panel.handleInput(ch);
    expect(plainText(panel)).toContain("Filter:");
    // Live filter currently matches nothing -> filter-empty message, not "No pending writes."
    expect(plainText(panel)).toContain("No items match filter");
    expect(plainText(panel)).not.toContain("No pending writes.");

    panel.handleInput("\x1b"); // Esc while typing restores backup "Alpha"
    expect(plainText(panel)).toContain("Filter: Alpha (1/2)");
    expect(plainText(panel)).toContain("Alpha rule");
    expect(plainText(panel)).not.toContain("Beta rule");
  });

  it("Backspace handles CJK characters and Ctrl+U clears the query", () => {
    const { panel } = makePanel({ items: [item("g1", "桌面环境")] });
    panel.handleInput("/");
    for (const ch of "桌面环境") panel.handleInput(ch);
    panel.handleInput("\x7f");
    expect(plainText(panel)).toContain("Filter: 桌面环");
    panel.handleInput("\x15");
    const filterLine = plainLines(panel).find((line) => line.includes("Filter:")) ?? "";
    expect(filterLine).not.toContain("桌面");
  });

  it("batch actions only touch visible marked cards, and auto-close ignores filtered-out pending items", async () => {
    const { panel, confirm } = makePanel({
      items: [item("g1", "alpha 目标"), item("g2", "beta 隐藏"), item("g3", "alpha 另一个")],
    });
    // Mark all 3 via a, then filter to alpha only.
    panel.handleInput("a");
    expect(panel.selectedIds).toEqual(["g1", "g2", "g3"]);
    panel.handleInput("/");
    for (const ch of "alpha") panel.handleInput(ch);
    panel.handleInput("\r");

    // Confirming the last visible filtered item? Confirm via batch c (acts on visible marked g1 & g3 only).
    panel.handleInput("c");
    await flush();
    expect(confirm.mock.calls.map((call) => call[0]).sort()).toEqual(["g1", "g3"]);
    // g2 is still pending outside the filter: panel must NOT auto-close!
    expect(panel.isFinished).toBe(false);

    // Esc clears filter to reveal g2; confirming g2 with y leaves zero unresolved -> closes.
    panel.handleInput("\x1b");
    expect(plainText(panel)).toContain("beta 隐藏");
    panel.handleInput("y");
    await flush();
    expect(confirm.mock.calls.map((call) => call[0])).toContain("g2");
    expect(panel.isFinished).toBe(true);
  });

  it("omits state-detail noise that repeats the badge or an already-shown risk on line 2", () => {
    const noisy = item("n1", "冗余状态说明", {
      state: "pending",
      stateDetail: "pending",
      operation: { scope: "global", action: "upsert", name: "r-one", category: "gotcha" },
    });
    const conflict = item("n2", "冲突原因", {
      state: "conflict",
      stateDetail: "baseline changed since proposal",
      risks: ["baseline changed"],
      operation: { scope: "self", action: "delete", name: "r-two" },
    });
    const { panel } = makePanel({ items: [noisy, conflict] });
    const lines = plainText(panel).split("\n");
    const n1Line2 = lines.find((l) => l.includes("[global]") && l.includes("r-one")) ?? "";
    const n2Line2 = lines.find((l) => l.includes("r-two")) ?? "";
    expect(n1Line2).toContain("gotcha");
    expect(n1Line2).not.toMatch(/· pending/);
    expect(n2Line2).toContain("baseline changed since proposal");
    expect(n2Line2).not.toContain("risk: baseline changed");
  });

  it("labels detail Summary state row with state label and coloured badge instead of a bare badge line", () => {
    const { panel } = makePanel({ items: [item("st1", "状态行测试")] });
    panel.handleInput("\r");
    const lines = plainText(panel).split("\n");
    const stateRow = lines.find((l) => /│\s+state\s+\[pending\]/.test(l));
    expect(stateRow).toBeDefined();
    expect(lines.some((l) => /│\s+\[pending\]\s*│$/.test(l))).toBe(false);
  });
});
