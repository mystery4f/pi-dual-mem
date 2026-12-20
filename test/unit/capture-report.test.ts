/**
 * Capture report rendering: all dynamic fields are bounded, redacted and
 * stripped of control characters before reaching the user.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { formatCaptureClearReport, formatCaptureInspectReport } from "../../src/capture-report.js";
import type {
  CaptureClearResult,
  CaptureInspectResult,
  CaptureRecord,
} from "../../src/capture-store.js";

function record(overrides: Partial<CaptureRecord> = {}): CaptureRecord {
  return {
    v: 1,
    id: "record-1",
    projectKey: "project-key",
    root: "/repo",
    cwd: "/repo",
    sessionId: "session-1",
    createdAt: "2026-12-20T00:00:00.000Z",
    kind: "tool",
    tool: { name: "read", outcome: "ok", path: "/repo/src/a.ts" },
    ...overrides,
  };
}

describe("capture reports", () => {
  it("redacts secrets and strips control characters from rendered capture fields", () => {
    const secret = "token=supersecretvalue";
    const result: CaptureInspectResult = {
      ok: true,
      active: 2,
      archive: 0,
      window: 120,
      outsideWindow: 0,
      records: [
        record({
          id: `rec-1\u0007${secret}`,
          tool: {
            name: `read\u0007${secret}`,
            outcome: `ok\u0007${secret}` as "ok",
            path: `/repo\u0007${secret}`,
          },
        }),
        record({
          id: "rec-2",
          kind: "assistant",
          text: undefined,
          thinking: `plan\t${secret}`,
        }),
      ],
    };

    const report = formatCaptureInspectReport(result, `project\u0007${secret}`);

    expect(report).toContain("[REDACTED]");
    expect(report).not.toContain("supersecretvalue");
    expect(report).not.toContain("\u0007");
    expect(report).not.toContain("\t");
    expect([...report].filter((char) => char !== "\n" && char.charCodeAt(0) < 32)).toEqual([]);
  });

  it("renders malformed tool records without throwing", () => {
    const malformed = record({ tool: null as unknown as CaptureRecord["tool"] });
    const result: CaptureInspectResult = {
      ok: true,
      active: 1,
      archive: 0,
      window: 120,
      outsideWindow: 0,
      records: [malformed],
    };

    const report = formatCaptureInspectReport(result, "project-key");
    expect(report).toContain("tool (malformed)");
  });

  it("redacts and strips control characters from skipped clear fields", () => {
    const secret = "password=supersecretvalue";
    const result: CaptureClearResult = {
      ok: true,
      removed: [],
      removedArchive: [],
      skipped: [
        {
          directory: `records\u0007${secret}` as "records",
          name: `bad\u0007${secret}.json`,
          reason: `invalid\u0007${secret}` as "invalid-record",
        },
      ],
    };

    const report = formatCaptureClearReport(result, "project-key", false);
    expect(report).toContain("[REDACTED]");
    expect(report).not.toContain("supersecretvalue");
    expect(report).not.toContain("\u0007");
  });
});
