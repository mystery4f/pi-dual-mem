/**
 * Unit tests for the above-editor status widget: a single width-bounded line
 * that toggles between library entry counts and the full usage status on left
 * click, preserves ANSI colors and truncates with an ellipsis instead of wrapping.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { StatusWidget } from "../../src/ui/status-widget.js";
import { createMouseEvent } from "../support/fake-pi.js";

const ESC = String.fromCharCode(27);
const MUTED = `${ESC}[38;2;118;129;134m`;
const GREEN = `${ESC}[38;2;104;183;141m`;
const PURPLE = `${ESC}[38;2;167;152;215m`;
const RESET = `${ESC}[0m`;

const BLUE = `${ESC}[38;2;105;173;208m`;

const COLLAPSED =
  `${MUTED}mem G${RESET} ${GREEN}3${RESET} ${MUTED}·${RESET} ` +
  `${MUTED}S${RESET} ${GREEN}1${RESET}  ${MUTED}│${RESET}  ` +
  `${MUTED}domains${RESET} ${GREEN}3${RESET}`;
const PLAIN_COLLAPSED = "mem G 3 · S 1  │  domains 3";

const STATUS =
  `${MUTED}mem G${RESET} ${GREEN}12%${RESET} ${MUTED}·${RESET} ` +
  `${MUTED}S${RESET} ${GREEN}4%${RESET}  ${MUTED}│${RESET}  ` +
  `${MUTED}domains${RESET}  ${GREEN}● self${RESET}  ${PURPLE}● pi-plugin${RESET}  ` +
  `${BLUE}● code-style${RESET}`;
const PLAIN_STATUS = "mem G 12% · S 4%  │  domains  ● self  ● pi-plugin  ● code-style";

function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
}

function createWidget(options: { initialExpanded?: boolean } = {}) {
  let expanded = options.initialExpanded === true;
  let toggles = 0;
  const widget = new StatusWidget({
    collapsed: COLLAPSED,
    expanded: STATUS,
    isExpanded: () => expanded,
    onToggle: () => {
      expanded = !expanded;
      toggles += 1;
    },
  });
  return { widget, expanded: () => expanded, toggles: () => toggles };
}

describe("StatusWidget", () => {
  it("starts with entry counts only and toggles the full status on left click", () => {
    const { widget, toggles } = createWidget();
    const collapsed = widget.render(120)[0] ?? "";
    expect(stripAnsi(collapsed)).toContain(` ${PLAIN_COLLAPSED} `);
    expect(stripAnsi(collapsed)).not.toContain("%");
    expect(stripAnsi(collapsed)).toContain("domains 3");
    expect(collapsed).toContain(`${MUTED}│${RESET}`);
    expect(collapsed).toContain(`${MUTED}domains${RESET} ${GREEN}3${RESET}`);
    expect(collapsed).toContain(`${MUTED}mem G${RESET}`);
    expect(collapsed).toContain(`${GREEN}3${RESET}`);
    expect(toggles()).toBe(0);

    expect(widget.handleMouse(createMouseEvent())).toEqual({ handled: true });
    expect(toggles()).toBe(1);

    const expanded = widget.render(120)[0] ?? "";
    expect(stripAnsi(expanded)).toContain(` ${PLAIN_STATUS} `);
    expect(expanded).toContain(`${GREEN}12%${RESET}`);
    expect(expanded).toContain(`${PURPLE}● pi-plugin${RESET}`);
    expect(expanded).toContain(`${BLUE}● code-style${RESET}`);

    expect(widget.handleMouse(createMouseEvent())).toEqual({ handled: true });
    expect(toggles()).toBe(2);
    expect(widget.render(120)[0]).toEqual(collapsed);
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
    expect(stripAnsi(widget.render(120)[0] ?? "")).not.toContain("%");
  });

  it("renders the full colored status on one line when the width is sufficient", () => {
    const { widget } = createWidget({ initialExpanded: true });
    for (const width of [120, 80]) {
      const lines = widget.render(width);
      expect(lines).toHaveLength(1);
      const line = lines[0] ?? "";
      expect(line).not.toContain("\n");
      expect(visibleWidth(line)).toBe(width);
      expect(stripAnsi(line)).toContain(` ${PLAIN_STATUS} `);
      expect(stripAnsi(line)).not.toContain("…");
      expect(line).toContain(`${MUTED}mem G${RESET}`);
      expect(line).toContain(`${GREEN}12%${RESET}`);
      expect(line).toContain(`${PURPLE}● pi-plugin${RESET}`);
      expect(line).toContain(`${BLUE}● code-style${RESET}`);
    }
  });

  it("truncates with a trailing ellipsis and keeps left-side colors on narrow widths", () => {
    const { widget } = createWidget({ initialExpanded: true });
    for (const width of [40, 20]) {
      const lines = widget.render(width);
      expect(lines).toHaveLength(1);
      const line = lines[0] ?? "";
      expect(line).not.toContain("\n");
      expect(visibleWidth(line)).toBe(width);
      const plain = stripAnsi(line);
      expect(plain).toContain("mem G");
      expect(plain.trimEnd().endsWith("…")).toBe(true);
      expect(line).toContain(`${MUTED}mem G${RESET}`);
      expect(line).toContain(`${GREEN}12%${RESET}`);
    }

    const narrow = widget.render(40)[0] ?? "";
    expect(stripAnsi(narrow)).toContain("domains");
    expect(stripAnsi(widget.render(20)[0] ?? "")).not.toContain("domains");
  });

  it("keeps the collapsed counts width-bounded on narrow columns", () => {
    const { widget } = createWidget();
    for (const width of [120, 80, 40]) {
      const lines = widget.render(width);
      expect(lines).toHaveLength(1);
      const line = lines[0] ?? "";
      expect(line).not.toContain("\n");
      expect(visibleWidth(line)).toBe(width);
      const plain = stripAnsi(line);
      expect(plain).toContain(PLAIN_COLLAPSED);
      expect(plain).not.toContain("%");
      expect(line).toContain(`${MUTED}domains${RESET} ${GREEN}3${RESET}`);
    }

    const narrow = widget.render(20)[0] ?? "";
    expect(narrow).not.toContain("\n");
    expect(visibleWidth(narrow)).toBe(20);
    const plain = stripAnsi(narrow);
    expect(plain).toContain("mem G");
    expect(plain.trimEnd().endsWith("…")).toBe(true);
    expect(plain).not.toContain("%");
  });

  it("stays within the width at tiny and zero widths", () => {
    for (const initialExpanded of [false, true]) {
      const { widget } = createWidget({ initialExpanded });
      expect(widget.render(0)).toEqual([""]);
      for (const width of [1, 2, 3, 4, 10]) {
        const lines = widget.render(width);
        expect(lines).toHaveLength(1);
        const line = lines[0] ?? "";
        expect(line).not.toContain("\n");
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it("keeps the same one-line result after invalidate", () => {
    for (const initialExpanded of [false, true]) {
      const { widget } = createWidget({ initialExpanded });
      const before = widget.render(40);
      widget.invalidate();
      expect(widget.render(40)).toEqual(before);
    }
  });
});
