/**
 * Pure status helpers: capture detail formatting for the folded status widget.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { formatCaptureDetail } from "../../src/status.js";

const ESC = String.fromCharCode(27);
function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
}

describe("formatCaptureDetail", () => {
  it("shows unread captures and hides the field when nothing is unread", () => {
    const detail = formatCaptureDetail({ unread: 3, outsideWindow: 0, refused: 0 });
    expect(detail).toBeDefined();
    expect(stripAnsi(detail ?? "")).toBe("capture 3 unread");
  });

  it("omits the capture field when unread and outsideWindow are both zero", () => {
    expect(formatCaptureDetail({ unread: 0, outsideWindow: 0, refused: 0 })).toBeUndefined();
    expect(formatCaptureDetail(undefined)).toBeUndefined();
  });

  it("keeps the outside field and joins it with unread", () => {
    const outsideOnly = formatCaptureDetail({ unread: 0, outsideWindow: 2, refused: 0 });
    expect(stripAnsi(outsideOnly ?? "")).toBe("capture 2 outside");
    expect(stripAnsi(outsideOnly ?? "")).not.toContain("unread");
    const both = formatCaptureDetail({ unread: 3, outsideWindow: 2, refused: 0 });
    expect(stripAnsi(both ?? "")).toBe("capture 3 unread · 2 outside");
  });
});
