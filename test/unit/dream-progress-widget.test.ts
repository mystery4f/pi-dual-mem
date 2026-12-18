/**
 * Unit tests for the transient dream progress widget: shows running/completed/
 * skipped/failed status, current stage, record and candidate counts, pending
 * count, and stays within every width.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import type { DreamProgress } from "../../src/dream.js";
import { DreamProgressWidget, formatDreamProgress } from "../../src/ui/dream-progress-widget.js";

function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");
}

describe("DreamProgressWidget", () => {
  it("renders running status, current stage, record counts, pending and candidates", () => {
    const widget = new DreamProgressWidget({
      outcome: "running",
      stage: "asking-model",
      total: 5,
      scanned: 2,
      outsideWindow: 1,
      pending: 2,
    });
    const lines = widget.render(120);
    const plain = stripAnsi(lines.join("\n"));
    expect(plain).toContain("dream running");
    expect(plain).toContain("asking model");
    expect(plain).toContain("records 2/5");
    expect(plain).toContain("outside 1");
    expect(plain).toContain("pending 2");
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
      pending: 3,
    });
    const plain = stripAnsi(widget.render(120).join("\n"));
    expect(plain).toContain("dream completed");
    expect(plain).toContain("records 5/5");
    expect(plain).toContain("consumed 5");
    expect(plain).toContain("remaining 0");
    expect(plain).toContain("pending 3");
    expect(plain).toContain(
      "candidates queued 1 · duplicates 2 · quarantined 1 · refusedCollision 1",
    );
    expect(plain).not.toContain("probing");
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
      error: "Dream skipped: invalid JSON",
    });
    const skippedPlain = stripAnsi(skipped.render(120).join("\n"));
    expect(skippedPlain).toContain("dream skipped");
    expect(skippedPlain).toContain("invalid JSON");

    const failed = new DreamProgressWidget({
      outcome: "failed",
      error: "provider timed out",
    });
    const failedPlain = stripAnsi(failed.render(120).join("\n"));
    expect(failedPlain).toContain("dream failed");
    expect(failedPlain).toContain("provider timed out");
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
});
