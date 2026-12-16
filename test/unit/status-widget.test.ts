/**
 * Unit tests for the above-editor status widget: a single width-bounded line
 * that preserves ANSI colors and truncates with an ellipsis instead of wrapping.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { StatusWidget } from "../../src/ui/status-widget.js";

const ESC = String.fromCharCode(27);
const MUTED = `${ESC}[38;2;118;129;134m`;
const GREEN = `${ESC}[38;2;104;183;141m`;
const PURPLE = `${ESC}[38;2;167;152;215m`;
const RESET = `${ESC}[0m`;

const STATUS =
  `${MUTED}mem G${RESET} ${GREEN}12%${RESET} ${MUTED}·${RESET} ` +
  `${MUTED}S${RESET} ${GREEN}4%${RESET}  ${MUTED}│${RESET}  ` +
  `${MUTED}domains${RESET}  ${GREEN}● self${RESET}  ${PURPLE}● pi-plugin${RESET}`;
const PLAIN_STATUS = "mem G 12% · S 4%  │  domains  ● self  ● pi-plugin";

function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
}

describe("StatusWidget", () => {
  it("renders the full colored status on one line when the width is sufficient", () => {
    const widget = new StatusWidget(STATUS);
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
    }
  });

  it("truncates with a trailing ellipsis and keeps left-side colors on narrow widths", () => {
    const widget = new StatusWidget(STATUS);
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

  it("stays within the width at tiny and zero widths", () => {
    const widget = new StatusWidget(STATUS);
    expect(widget.render(0)).toEqual([""]);
    for (const width of [1, 2, 3, 4, 10]) {
      const lines = widget.render(width);
      expect(lines).toHaveLength(1);
      const line = lines[0] ?? "";
      expect(line).not.toContain("\n");
      expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
  });

  it("keeps the same one-line result after invalidate", () => {
    const widget = new StatusWidget(STATUS);
    const before = widget.render(40);
    widget.invalidate();
    expect(widget.render(40)).toEqual(before);
  });
});
