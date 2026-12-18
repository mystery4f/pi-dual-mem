/**
 * Unit tests for the above-editor status widget: a single width-bounded line
 * that toggles between library entry counts and the usage status on left click.
 * The expanded line keeps ANSI colors and drops lower-priority segments
 * (capture stats, domain badges, then pending writes) as the width shrinks;
 * only the usage line itself falls back to an ellipsis.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { type ExpandedStatus, StatusWidget } from "../../src/ui/status-widget.js";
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

const USAGE =
  `${MUTED}mem G${RESET} ${GREEN}12%${RESET} ${MUTED}·${RESET} ` +
  `${MUTED}S${RESET} ${GREEN}4%${RESET}`;
const DOMAINS_HEADER = `${MUTED}domains${RESET}`;
const EXPANDED: ExpandedStatus = {
  usage: USAGE,
  domainsLabel: DOMAINS_HEADER,
  domains: [
    `${GREEN}● self${RESET}`,
    `${PURPLE}● pi-plugin${RESET}`,
    `${BLUE}● code-style${RESET}`,
  ],
  domainsCompact: `${DOMAINS_HEADER} ${GREEN}3${RESET}`,
};
const PLAIN_STATUS = "mem G 12% · S 4%  │  domains  ● self  ● pi-plugin  ● code-style";

function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
}

function createWidget(
  options: { initialExpanded?: boolean; expanded?: Partial<ExpandedStatus> } = {},
) {
  let expanded = options.initialExpanded === true;
  let toggles = 0;
  const widget = new StatusWidget({
    collapsed: COLLAPSED,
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

  it("drops capture stats, then domain badges, then pending writes as the width shrinks", () => {
    const capture = `${MUTED}capture 2 provisional pending · 6 refused${RESET}`;
    const pending = `${MUTED}pending: 1 (dream 1)${RESET}`;
    const { widget } = createWidget({ initialExpanded: true, expanded: { capture, pending } });

    const all = widget.render(140)[0] ?? "";
    expect(visibleWidth(all)).toBe(140);
    expect(stripAnsi(all)).toContain("capture 2 provisional pending · 6 refused");
    expect(stripAnsi(all)).toContain("pending: 1 (dream 1)");
    expect(stripAnsi(all)).not.toContain("…");

    const noCapture = widget.render(120)[0] ?? "";
    expect(visibleWidth(noCapture)).toBe(120);
    expect(stripAnsi(noCapture)).not.toContain("capture");
    expect(stripAnsi(noCapture)).toContain("● code-style");
    expect(stripAnsi(noCapture)).toContain("pending: 1 (dream 1)");
    expect(stripAnsi(noCapture)).not.toContain("…");

    const partialBadges = widget.render(80)[0] ?? "";
    expect(visibleWidth(partialBadges)).toBe(80);
    const partialPlain = stripAnsi(partialBadges);
    expect(partialPlain).toContain("● self");
    expect(partialPlain).toContain("● pi-plugin");
    expect(partialPlain).toContain("+1");
    expect(partialBadges).toContain(`${MUTED}+1${RESET}`);
    expect(partialPlain).not.toContain("● code-style");
    expect(partialPlain).toContain("pending: 1 (dream 1)");
    expect(partialPlain).not.toContain("capture");
    expect(partialPlain).not.toContain("…");

    const compactDomains = widget.render(60)[0] ?? "";
    expect(visibleWidth(compactDomains)).toBe(60);
    const compactPlain = stripAnsi(compactDomains);
    expect(compactPlain).toContain("domains 3");
    expect(compactPlain).toContain("pending: 1 (dream 1)");
    expect(compactPlain).not.toContain("● self");
    expect(compactPlain).not.toContain("…");

    const pendingOnly = widget.render(50)[0] ?? "";
    expect(visibleWidth(pendingOnly)).toBe(50);
    const pendingPlain = stripAnsi(pendingOnly);
    expect(pendingPlain).toContain("pending: 1 (dream 1)");
    expect(pendingPlain).not.toContain("domains");
    expect(pendingPlain).not.toContain("…");

    const domainsWithoutPending = widget.render(40)[0] ?? "";
    expect(visibleWidth(domainsWithoutPending)).toBe(40);
    const domainsPlain = stripAnsi(domainsWithoutPending);
    expect(domainsPlain).toContain("mem G 12% · S 4%  │  domains 3");
    expect(domainsPlain).not.toContain("pending");
    expect(domainsPlain).not.toContain("● self");

    const usageOnly = widget.render(20)[0] ?? "";
    expect(visibleWidth(usageOnly)).toBe(20);
    expect(stripAnsi(usageOnly).trimEnd()).toBe(" mem G 12% · S 4%");
  });

  it("truncates the usage line with a trailing ellipsis when even it does not fit", () => {
    const { widget } = createWidget({ initialExpanded: true });
    const line = widget.render(10)[0] ?? "";
    expect(visibleWidth(line)).toBe(10);
    const plain = stripAnsi(line);
    expect(plain).toContain("mem G");
    expect(plain.trimEnd().endsWith("…")).toBe(true);
    expect(line).toContain(`${MUTED}mem G${RESET}`);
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
