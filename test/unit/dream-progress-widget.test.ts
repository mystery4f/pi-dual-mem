/**
 * Unit tests for the transient dream progress widget: shows running/completed/
 * skipped/failed status, current stage, record and candidate counts, and stays
 * within every width.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import type { DreamProgress } from "../../src/dream-run.js";
import {
  DreamProgressWidget,
  formatDreamProgress,
  formatRelativeAge,
} from "../../src/ui/dream-progress-widget.js";
import { createMouseEvent } from "../support/fake-pi.js";

function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");
}

describe("DreamProgressWidget", () => {
  it("renders running status, current stage, record counts and candidates", () => {
    const widget = new DreamProgressWidget({
      outcome: "running",
      stage: "asking-model",
      total: 5,
      scanned: 2,
      outsideWindow: 1,
    });
    const lines = widget.render(120);
    const plain = stripAnsi(lines.join("\n"));
    expect(plain).toContain("dream running");
    expect(plain).toContain("asking model");
    expect(plain).toContain("records 2/5");
    expect(plain).not.toContain("pending");
    expect(plain).not.toContain("outside 1");
    for (const line of lines) {
      expect(line).not.toContain("\n");
      expect(visibleWidth(line)).toBe(120);
      expect(line).toContain("\x1b[38;2;");
    }
  });

  it("shows completed status and queued/duplicate candidate counts", () => {
    const widget = new DreamProgressWidget({
      outcome: "completed",
      total: 5,
      scanned: 5,
      outsideWindow: 0,
      consumed: 5,
      remaining: 0,
      queued: 1,
      duplicates: 2,
      quarantined: 1,
      skipped: 0,
      refusedCollision: 1,
    });
    const collapsed = stripAnsi(widget.render(120).join("\n"));
    expect(collapsed).toContain("dream completed");
    expect(collapsed).toContain("records 5/5");
    expect(collapsed).not.toContain("pending");
    expect(collapsed).toContain(
      "candidates queued 1 · duplicates 2 · quarantined 1 · refusedCollision 1",
    );
    expect(collapsed).not.toContain("consumed 5");
    expect(collapsed).not.toContain("remaining 0");
    expect(collapsed).not.toContain("skipped 0");
    expect(collapsed).not.toContain("probing");

    widget.handleMouse?.(createMouseEvent());
    const expanded = stripAnsi(widget.render(120).join("\n"));
    expect(expanded).toContain("records 5/5");
    expect(expanded).toContain(
      "candidates queued 1 · duplicates 2 · quarantined 1 · refusedCollision 1",
    );
    expect(expanded).not.toContain("consumed 5");
    expect(expanded).not.toContain("remaining 0");
    expect(expanded).not.toContain("outside");
    expect(expanded).not.toContain("skipped 0");
  });

  it("maps every stage to a readable label and omits stages on final states", () => {
    const expected: Record<string, string> = {
      scanning: "scanning captures",
      "asking-model": "asking model",
      validating: "validating response",
      queuing: "queuing candidates",
      saving: "saving report",
    };
    for (const [stage, label] of Object.entries(expected)) {
      const plain = stripAnsi(
        formatDreamProgress(
          { outcome: "running", stage: stage as DreamProgress["stage"] },
          120,
        ).join("\n"),
      );
      expect(plain).toContain(label);
    }
    const completed = stripAnsi(
      formatDreamProgress({ outcome: "completed", stage: "saving" }, 120).join("\n"),
    );
    expect(completed).toBe("dream completed");
  });

  it("renders skipped and failed states with their error text", () => {
    const skipped = new DreamProgressWidget({
      outcome: "skipped",
      total: 1,
      scanned: 1,
      error: "Dream cancelled.",
    });
    const skippedPlain = stripAnsi(skipped.render(120).join("\n"));
    expect(skippedPlain).toContain("dream skipped");
    expect(skippedPlain).toContain("cancelled");

    const failed = new DreamProgressWidget({
      outcome: "failed",
      error: "provider timed out",
    });
    const failedPlain = stripAnsi(failed.render(120).join("\n"));
    expect(failedPlain).toContain("dream failed");
    expect(failedPlain).toContain("provider timed out");
  });
  it("renders cancelled and interrupted outcomes with warning color", () => {
    for (const outcome of ["cancelled", "interrupted"] as const) {
      const plain = stripAnsi(
        new DreamProgressWidget({
          outcome,
          error: "Dream heartbeat expired; the outcome is unknown.",
        })
          .render(120)
          .join("\n"),
      );
      expect(plain).toContain(`dream ${outcome}`);
      expect(plain).toContain("unknown");
    }
  });

  it("updates in place and stays within every width", () => {
    const widget = new DreamProgressWidget({ outcome: "running", stage: "scanning" });
    expect(stripAnsi(widget.render(80).join("\n"))).toContain("scanning captures");
    widget.update({
      outcome: "failed",
      error: "a very long provider failure message that must be clipped safely",
    });
    for (const width of [80, 40, 20, 10, 1, 0]) {
      const lines = widget.render(width);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).not.toContain("\n");
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
    expect(widget.render(0)).toEqual([""]);
    const clipped = stripAnsi(widget.render(20).join("\n"));
    expect(clipped).toContain("dream failed");
    expect(clipped).toContain("…");
    widget.invalidate();
    expect(widget.render(80)).toEqual(widget.render(80));
  });
  it("shows model/project context and expands all details on left click", () => {
    const widget = new DreamProgressWidget({
      outcome: "running",
      stage: "asking-model",
      model: "magpie/group/free-mini",
      project: "github.com/mystery4f/pi-dual-mem",
      total: 5,
      scanned: 2,
      outsideWindow: 0,
      unreadable: 0,
      consumed: 2,
      remaining: 3,
      queued: 1,
      duplicates: 2,
      quarantined: 0,
      skipped: 0,
      refusedCollision: 0,
    });
    let repaints = 0;
    widget.setRequestRender(() => {
      repaints += 1;
    });
    const collapsedLines = widget.render(120);
    const collapsed = stripAnsi(collapsedLines.join("\n"));
    expect(collapsedLines).toHaveLength(1);
    expect(collapsed).toContain("dream running");
    expect(collapsed).toContain("asking model");
    expect(collapsed).toContain("records 2/5");
    expect(collapsed).toContain("candidates queued 1 · duplicates 2");
    expect(collapsed).not.toContain("model magpie/group/free-mini");
    expect(collapsed).not.toContain("project github.com/mystery4f/pi-dual-mem");
    expect(collapsed).not.toContain("outside 0");
    expect(collapsed).not.toContain("unreadable 0");
    expect(collapsed).not.toContain("pending");
    expect(collapsed).not.toContain("quarantined 0");

    expect(widget.handleMouse?.(createMouseEvent({ button: "right" }))).toBeUndefined();
    expect(repaints).toBe(0);
    expect(widget.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    expect(repaints).toBe(1);
    const expandedLines = widget.render(120);
    const expanded = stripAnsi(expandedLines.join("\n"));
    expect(expanded).toContain("model magpie/group/free-mini");
    expect(expanded).toContain("project github.com/mystery4f/pi-dual-mem");
    expect(expanded).toContain("records 2/5");
    expect(expanded).not.toContain("outside");
    expect(expanded).not.toContain("unreadable");
    expect(expanded).not.toContain("consumed");
    expect(expanded).not.toContain("remaining");
    expect(expanded).not.toContain("pending");
    expect(expanded).toContain("candidates queued 1 · duplicates 2");
    expect(expanded).not.toContain("quarantined 0");
    expect(expanded).not.toContain("skipped 0");
    expect(expanded).not.toContain("refusedCollision 0");
    expect(expandedLines.length).toBeGreaterThan(collapsedLines.length);

    expect(widget.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    expect(repaints).toBe(2);
    expect(stripAnsi(widget.render(120).join("\n"))).not.toContain("quarantined 0");
  });

  it("renders the report path for completed runs and exposes all counts when expanded", () => {
    const widget = new DreamProgressWidget({
      outcome: "completed",
      model: "magpie/group/free-mini",
      project: "github.com/mystery4f/pi-dual-mem",
      reportPath: "/tmp/pi-dual-mem/dreams/2026-12-19T00-00-00-000Z.md",
      total: 3,
      scanned: 3,
      outsideWindow: 0,
      unreadable: 2,
      consumed: 3,
      remaining: 0,
      queued: 4,
      duplicates: 1,
      quarantined: 0,
      skipped: 0,
      refusedCollision: 0,
    });
    const collapsed = stripAnsi(widget.render(120).join("\n"));
    expect(collapsed).toContain("dream completed");
    expect(collapsed).toContain("records 3/3");
    expect(collapsed).not.toContain("pending");
    expect(collapsed).toContain("candidates queued 4 · duplicates 1");
    expect(collapsed).not.toContain("report /tmp/pi-dual-mem/dreams/2026-12-19T00-00-00-000Z.md");
    expect(collapsed).not.toContain("unreadable 2");
    expect(collapsed).not.toContain("quarantined 0");

    widget.handleMouse?.(createMouseEvent());
    const expanded = stripAnsi(widget.render(120).join("\n"));
    expect(expanded).toContain("report /tmp/pi-dual-mem/dreams/2026-12-19T00-00-00-000Z.md");
    expect(expanded).toContain("unreadable 2");
    expect(expanded).toContain("records 3/3");
    expect(expanded).not.toContain("pending");
    expect(expanded).toContain("candidates queued 4 · duplicates 1");
    expect(expanded).not.toContain("quarantined 0");
    expect(expanded).not.toContain("skipped 0");
    expect(expanded).not.toContain("refusedCollision 0");
  });

  it("keeps expanded details width-bounded at narrow widths", () => {
    const widget = new DreamProgressWidget({
      outcome: "failed",
      model: "magpie/group/free-mini",
      project: "github.com/mystery4f/pi-dual-mem",
      total: 3,
      scanned: 3,
      outsideWindow: 1,
      unreadable: 2,
      consumed: 3,
      remaining: 0,
      queued: 2,
      duplicates: 1,
      quarantined: 1,
      skipped: 1,
      refusedCollision: 1,
      error: "provider timed out after 180000ms waiting for the configured model",
    });
    widget.handleMouse?.(createMouseEvent());
    for (const width of [120, 80, 40, 20, 10, 1]) {
      const lines = widget.render(width);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).not.toContain("\n");
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
    expect(widget.render(0)).toEqual([""]);
    expect(stripAnsi(widget.render(40).join("\n"))).toContain("dream failed");
  });
  it("shows relative age for finished outcomes in collapsed and expanded views", () => {
    const finishedAt = "2026-12-19T10:00:00.000Z";
    const base = Date.parse(finishedAt);
    const cases: Array<[number, string]> = [
      [base + 59_000, "just now"],
      [base + 5 * 60_000, "5m ago"],
      [base + 3 * 3_600_000, "3h ago"],
      [base + 2 * 86_400_000, "2d ago"],
    ];
    for (const [now, age] of cases) {
      const progress: DreamProgress = { outcome: "completed", finishedAt };
      const collapsed = stripAnsi(formatDreamProgress(progress, 120, false, now).join("\n"));
      const expanded = stripAnsi(formatDreamProgress(progress, 120, true, now).join("\n"));
      expect(collapsed).toContain(`dream completed · ${age}`);
      expect(expanded).toContain(`dream completed · ${age}`);
      expect(formatRelativeAge(finishedAt, now)).toBe(age);
    }
  });

  it("shows age for failed outcomes and no age while running", () => {
    const now = Date.parse("2026-12-19T12:00:00.000Z");
    const failed = stripAnsi(
      formatDreamProgress(
        { outcome: "failed", finishedAt: "2026-12-19T11:58:00.000Z" },
        120,
        false,
        now,
      ).join("\n"),
    );
    expect(failed).toContain("dream failed · 2m ago");
    const running = stripAnsi(
      formatDreamProgress(
        { outcome: "running", finishedAt: "2026-12-19T11:58:00.000Z" },
        120,
        true,
        now,
      ).join("\n"),
    );
    expect(running).toContain("dream running");
    expect(running).not.toContain("ago");
  });

  it("splits multi-line errors into single-line rows in collapsed and expanded views", () => {
    const progress: DreamProgress = {
      outcome: "failed",
      error: "first line\nsecond line\r\nthird line",
    };
    const collapsed = formatDreamProgress(progress, 120, false);
    expect(collapsed).toHaveLength(1);
    const collapsedText = collapsed[0] ?? "";
    expect(collapsedText).not.toContain("\n");
    expect(stripAnsi(collapsedText)).toContain("first line");
    expect(stripAnsi(collapsedText)).toContain("…");
    expect(stripAnsi(collapsedText)).not.toContain("second line");
    const expanded = formatDreamProgress(progress, 120, true);
    expect(expanded.length).toBeGreaterThan(1);
    for (const line of expanded) expect(line).not.toContain("\n");
    const expandedText = stripAnsi(expanded.join("\n"));
    expect(expandedText).toContain("first line");
    expect(expandedText).toContain("second line");
    expect(expandedText).toContain("third line");

    const many = {
      outcome: "failed" as const,
      error: Array.from({ length: 10 }, (_, index) => `error row ${index + 1}`).join("\n"),
    };
    const limited = formatDreamProgress(many, 20, true);
    expect(limited.length).toBeLessThanOrEqual(9);
    for (const line of limited) {
      expect(line).not.toContain("\n");
      expect(visibleWidth(line)).toBeLessThanOrEqual(20);
    }
  });
});
