/**
 * Unit tests for the above-editor status widget: a compact folded line and a
 * multi-line expanded card. The folded line keeps usage, pending and dream
 * activity while dropping the domain count first; the expanded card renders
 * semantic rows (usage, actions, domains/capture) and never drops an entire
 * actionable row because the terminal is narrow.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import {
  type ExpandedStatus,
  type FoldedStatus,
  StatusWidget,
} from "../../src/ui/status-widget.js";
import { createMouseEvent } from "../support/fake-pi.js";

const ESC = String.fromCharCode(27);
const MUTED = `${ESC}[38;2;118;129;134m`;
const GREEN = `${ESC}[38;2;104;183;141m`;
const AMBER = `${ESC}[38;2;222;141;90m`;
const PURPLE = `${ESC}[38;2;167;152;215m`;
const BLUE = `${ESC}[38;2;105;173;208m`;
const RESET = `${ESC}[0m`;

const USAGE =
  `${MUTED}mem G${RESET} ${GREEN}12%${RESET} ${MUTED}·${RESET} ` +
  `${MUTED}S${RESET} ${GREEN}4%${RESET}`;
const DOMAINS_HEADER = `${MUTED}domains${RESET}`;
const FOLDED: FoldedStatus = {
  usage: USAGE,
  domains: `${DOMAINS_HEADER} ${GREEN}3${RESET}`,
  pending: `${MUTED}pending${RESET} ${AMBER}1${RESET}`,
  dream: `${MUTED}dream${RESET} ${BLUE}running${RESET}`,
};
const EXPANDED: ExpandedStatus = {
  usage: USAGE,
  actions: [
    `${MUTED}pending: 1 (dream 1)${RESET}`,
    `${MUTED}shared 1${RESET}`,
    `${MUTED}local 0${RESET}`,
    `${MUTED}refused 2${RESET}`,
  ],
  domainsLabel: DOMAINS_HEADER,
  domains: [
    `${GREEN}● self${RESET}`,
    `${PURPLE}● pi-plugin${RESET}`,
    `${BLUE}● code-style${RESET}`,
  ],
  domainsCompact: `${DOMAINS_HEADER} ${GREEN}3${RESET}`,
  capture: `${MUTED}capture 2 active · 6 outside${RESET}`,
};
function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
}
function createWidget(
  options: {
    initialExpanded?: boolean;
    folded?: Partial<FoldedStatus>;
    expanded?: Partial<ExpandedStatus>;
  } = {},
) {
  let expanded = options.initialExpanded === true;
  let toggles = 0;
  const widget = new StatusWidget({
    folded: { ...FOLDED, ...options.folded },
    expanded: { ...EXPANDED, ...options.expanded },
    isExpanded: () => expanded,
    onToggle: () => {
      expanded = !expanded;
      toggles += 1;
    },
  });
  return { widget, expanded: () => expanded, toggles: () => toggles };
}
describe("StatusWidget", () => {
  it("starts folded and toggles the expanded card on left click", () => {
    const { widget, toggles } = createWidget();
    const folded = widget.render(120)[0] ?? "";
    const foldedPlain = stripAnsi(folded);
    expect(foldedPlain).toContain("mem G 12% · S 4%");
    expect(foldedPlain).toContain("domains 3");
    expect(foldedPlain).toContain("pending 1");
    expect(foldedPlain).toContain("dream running");
    expect(foldedPlain).not.toContain("● self");
    expect(foldedPlain).not.toContain("capture");
    expect(toggles()).toBe(0);

    expect(widget.handleMouse(createMouseEvent())).toEqual({ handled: true });
    expect(toggles()).toBe(1);
    const expanded = widget.render(120);
    expect(expanded.length).toBeGreaterThan(1);
    const expandedPlain = stripAnsi(expanded.join("\n"));
    expect(expandedPlain).toContain("pending: 1 (dream 1)");
    expect(expandedPlain).toContain("shared 1 · local 0");
    expect(expandedPlain).toContain("refused 2");
    expect(expandedPlain).toContain("domains  ● self  ● pi-plugin  ● code-style");
    expect(expandedPlain).toContain("capture 2 active · 6 outside");
    expect(expanded.join("\n")).toContain(`${PURPLE}● pi-plugin${RESET}`);

    expect(widget.handleMouse(createMouseEvent())).toEqual({ handled: true });
    expect(toggles()).toBe(2);
    expect(widget.render(120)[0]).toEqual(folded);
  });

  it("ignores mouse events that are not a left click", () => {
    const { widget, toggles } = createWidget();
    const events = [
      createMouseEvent({ button: "right" }),
      createMouseEvent({ button: "middle" }),
      createMouseEvent({ type: "press" }),
      createMouseEvent({ type: "release" }),
      createMouseEvent({ type: "move", button: "none" }),
      createMouseEvent({ type: "drag", button: "left" }),
      createMouseEvent({ type: "wheel", button: "none" }),
    ];
    for (const event of events) {
      expect(widget.handleMouse(event)).toBeUndefined();
    }
    expect(toggles()).toBe(0);
    expect(stripAnsi(widget.render(120)[0] ?? "")).toContain("mem G 12%");
  });

  it("renders the expanded card as semantic rows within the width", () => {
    const { widget } = createWidget({ initialExpanded: true });
    const lines = widget.render(120);
    expect(lines.length).toBe(3);
    for (const line of lines) {
      expect(line).not.toContain("\n");
      expect(visibleWidth(line)).toBe(120);
    }
    const plain = stripAnsi(lines.join("\n"));
    expect(plain).toContain("mem G 12% · S 4%");
    expect(plain).toContain("pending: 1 (dream 1) · shared 1 · local 0 · refused 2");
    expect(plain).toContain("domains  ● self  ● pi-plugin  ● code-style");
    expect(plain).toContain("capture 2 active · 6 outside");
    expect(plain).not.toContain("provisional pending");
    for (const line of lines) {
      expect(line).toContain("\x1b[38;2;");
    }
  });

  it("folds away the domain count first and keeps pending and dream activity", () => {
    const { widget } = createWidget();
    for (const width of [120, 60]) {
      const line = widget.render(width)[0] ?? "";
      expect(visibleWidth(line)).toBe(width);
      const plain = stripAnsi(line);
      expect(plain).toContain("domains 3");
      expect(plain).toContain("pending 1");
      expect(plain).toContain("dream running");
    }
    const narrow = widget.render(50)[0] ?? "";
    expect(visibleWidth(narrow)).toBe(50);
    const narrowPlain = stripAnsi(narrow);
    expect(narrowPlain).not.toContain("domains");
    expect(narrowPlain).toContain("mem G 12%");
    expect(narrowPlain).toContain("pending 1");
    expect(narrowPlain).toContain("dream running");
    expect(narrowPlain).not.toContain("…");

    const tiny = widget.render(20)[0] ?? "";
    expect(visibleWidth(tiny)).toBe(20);
    expect(stripAnsi(tiny)).toContain("mem G");
    expect(stripAnsi(tiny).trimEnd().endsWith("…")).toBe(true);
    expect(tiny).toContain(`${MUTED}mem G${RESET}`);
  });

  it("wraps action rows and keeps actionable text at medium widths", () => {
    const { widget } = createWidget({ initialExpanded: true });
    for (const width of [80, 60, 50, 40]) {
      const lines = widget.render(width);
      expect(lines.length).toBeGreaterThan(2);
      for (const line of lines) {
        expect(line).not.toContain("\n");
        expect(visibleWidth(line)).toBe(width);
      }
      const plain = stripAnsi(lines.join("\n"));
      expect(plain).toContain("mem G 12% · S 4%");
      expect(plain).toContain("pending: 1 (dream 1)");
      expect(plain).toContain("shared 1");
      expect(plain).toContain("local 0");
      expect(plain).toContain("refused 2");
      expect(plain).not.toContain("…");
    }
  });

  it("truncates domains with +k and falls back to the compact count", () => {
    const { widget } = createWidget({ initialExpanded: true });
    const partialLines = widget.render(40);
    const partial = partialLines.join("\n");
    const partialPlain = stripAnsi(partial);
    expect(partialPlain).toContain("● self");
    expect(partialPlain).toContain("● pi-plugin");
    expect(partialPlain).toContain("+1");
    expect(partialPlain).not.toContain("● code-style");
    expect(partial).toContain(`${MUTED}+1${RESET}`);

    const compactLines = widget.render(20);
    for (const line of compactLines) {
      expect(visibleWidth(line)).toBe(20);
    }
    const compactPlain = stripAnsi(compactLines.join("\n"));
    expect(compactPlain).toContain("domains 3");
    expect(compactPlain).not.toContain("● self");
  });

  it("keeps every line within tiny and zero widths", () => {
    for (const initialExpanded of [false, true]) {
      const { widget } = createWidget({ initialExpanded });
      expect(widget.render(0)).toEqual([""]);
      for (const width of [1, 2, 3, 4, 10]) {
        const lines = widget.render(width);
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) {
          expect(line).not.toContain("\n");
          expect(visibleWidth(line)).toBeLessThanOrEqual(width);
        }
      }
    }
  });

  it("uses the usage remainder for the final narrow fallback", () => {
    const { widget } = createWidget({ initialExpanded: true });
    const lines = widget.render(10);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    const usage = lines[0] ?? "";
    expect(visibleWidth(usage)).toBe(10);
    const plain = stripAnsi(usage);
    expect(plain).toContain("mem G");
    expect(plain.trimEnd().endsWith("…")).toBe(true);
    expect(usage).toContain(`${MUTED}mem G${RESET}`);
  });

  it("keeps the same rendered result after invalidate", () => {
    for (const initialExpanded of [false, true]) {
      const { widget } = createWidget({ initialExpanded });
      const before = widget.render(40);
      widget.invalidate();
      expect(widget.render(40)).toEqual(before);
    }
  });
});
