/**
 * Unit tests for the combined above-editor panel: one border around the status
 * widget and optional dream progress widget, plus an inner border on expanded cards.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import type { DreamProgress } from "../../src/dream-run.js";
import { PanelWidget } from "../../src/ui/panel-widget.js";
import type { ExpandedStatus, FoldedStatus } from "../../src/ui/status-widget.js";
import { createMouseEvent } from "../support/fake-pi.js";

const ESC = String.fromCharCode(27);
const RESET = `${ESC}[0m`;
const USAGE = `${ESC}[38;2;118;129;134mmem G${RESET} ${ESC}[38;2;104;183;141m12%${RESET}`;
const FOLDED: FoldedStatus = {
  usage: USAGE,
  domains: `${ESC}[38;2;118;129;134mdomains${RESET} ${ESC}[38;2;104;183;141m3${RESET}`,
};
const EXPANDED: ExpandedStatus = {
  usage: USAGE,
  domainsLabel: `${ESC}[38;2;118;129;134mdomains${RESET}`,
  domains: [`${ESC}[38;2;104;183;141m● self${RESET}`],
  domainsCompact: `${ESC}[38;2;118;129;134mdomains${RESET} ${ESC}[38;2;104;183;141m3${RESET}`,
};
const PROGRESS: DreamProgress = {
  outcome: "running",
  stage: "asking-model",
  model: "test/dream-1",
  project: "demo",
  scanned: 1,
  total: 2,
};

function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
}

function createPanel(options: { progress?: DreamProgress } = {}) {
  let statusExpanded = false;
  let progressExpanded = false;
  let statusToggles = 0;
  let progressToggles = 0;
  const widget = new PanelWidget({
    status: { folded: FOLDED, expanded: EXPANDED },
    ...(options.progress === undefined ? {} : { progress: options.progress }),
    isStatusExpanded: () => statusExpanded,
    onToggleStatus: () => {
      statusExpanded = !statusExpanded;
      statusToggles += 1;
    },
    isProgressExpanded: () => progressExpanded,
    onToggleProgress: () => {
      progressExpanded = !progressExpanded;
      progressToggles += 1;
    },
  });
  return {
    widget,
    statusExpanded: () => statusExpanded,
    progressExpanded: () => progressExpanded,
    statusToggles: () => statusToggles,
    progressToggles: () => progressToggles,
  };
}

describe("PanelWidget", () => {
  it("draws one titled border around status and dream progress", () => {
    const { widget } = createPanel({ progress: PROGRESS });
    const lines = widget.render(100);
    expect(lines).toHaveLength(4);
    const plain = stripAnsi(lines.join("\n"));
    expect(lines[0]).toContain("╭─ pi-dual-mem ");
    expect(lines[lines.length - 1]).toContain("╰");
    expect(plain).toContain("mem G 12%");
    expect(plain).toContain("dream running");
    expect(plain).toContain("asking model");
    expect(plain).toContain("records 1/2");
  });

  it("renders only the boxed status when no dream progress exists", () => {
    const { widget } = createPanel();
    const lines = widget.render(100);
    expect(lines).toHaveLength(3);
    const plain = stripAnsi(lines.join("\n"));
    expect(plain).toContain("mem G 12%");
    expect(plain).not.toContain("dream running");
  });

  it("toggles status from the status area and progress from the progress row", () => {
    const panel = createPanel({ progress: PROGRESS });
    expect(panel.widget.handleMouse?.(createMouseEvent({ y: 0 }))).toEqual({ handled: true });
    expect(panel.statusExpanded()).toBe(true);
    expect(panel.progressExpanded()).toBe(false);
    expect(panel.statusToggles()).toBe(1);
    expect(panel.widget.handleMouse?.(createMouseEvent({ y: 0 }))).toEqual({ handled: true });
    expect(panel.statusExpanded()).toBe(false);

    panel.widget.render(100);
    expect(panel.widget.handleMouse?.(createMouseEvent({ y: 2 }))).toEqual({ handled: true });
    expect(panel.progressExpanded()).toBe(true);
    expect(panel.progressToggles()).toBe(1);
    expect(stripAnsi(panel.widget.render(100).join("\n"))).toContain("model test/dream-1");
  });

  it("wraps expanded cards in an inner border while folded rows stay plain", () => {
    const panel = createPanel({ progress: PROGRESS });
    const folded = stripAnsi(panel.widget.render(100).join("\n"));
    expect(folded.match(/╭/g)?.length).toBe(1);

    panel.widget.handleMouse?.(createMouseEvent({ y: 1 }));
    const statusCard = stripAnsi(panel.widget.render(100).join("\n"));
    expect(statusCard.match(/╭/g)?.length).toBe(2);
    expect(statusCard).toContain(`│ ╭${"─".repeat(92)}╮ │`);
    expect(statusCard).toContain(`│ ╰${"─".repeat(92)}╯ │`);

    const progressRow = statusCard.split("\n").findIndex((line) => line.includes("dream running"));
    panel.widget.handleMouse?.(createMouseEvent({ y: progressRow }));
    const both = stripAnsi(panel.widget.render(100).join("\n"));
    expect(both.match(/╭/g)?.length).toBe(3);
    expect(both).toContain("model test/dream-1");
    for (const width of [100, 40, 20, 8]) {
      for (const line of panel.widget.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it("keeps every rendered line within the requested width", () => {
    const { widget } = createPanel({ progress: PROGRESS });
    for (const width of [120, 80, 40, 20, 6, 5, 4, 1]) {
      const lines = widget.render(width);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).not.toContain("\n");
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });
});
