/**
 * Dream proposal admission checks: timeless memory passes, session logs fail.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import {
  describeMemoryAdmissionViolation,
  findMemoryAdmissionViolation,
} from "../../src/memory-admission.js";

describe("memory admission gate", () => {
  it("accepts timeless rules and facts that a new session can use", () => {
    expect(
      findMemoryAdmissionViolation({
        name: "Pending panel uses a single accent color",
        description: "Pending review panel color constraint",
        content:
          "The pending review panel uses one accent color plus default text colors; it does not color-code scopes or actions.",
      }),
    ).toBeUndefined();
    expect(
      findMemoryAdmissionViolation({
        name: "Ask before editing configuration files",
        description: "Configuration edit consent",
        content:
          "Ask the user for explicit consent before editing configuration files that affect other sessions.",
      }),
    ).toBeUndefined();
    expect(
      findMemoryAdmissionViolation({
        name: "Record retention stays at ninety days",
        description: "Capture retention window",
        content: "The capture store retains records for ninety days before compaction.",
      }),
    ).toBeUndefined();
  });

  it("rejects note-taking labels, calendar dates and session-log narration", () => {
    expect(
      findMemoryAdmissionViolation({
        name: "记录本机 gh TLS 超时走代理重试的工作流",
        content: "Retry gh through the proxy once when TLS hangs.",
      }),
    ).toMatchObject({ field: "name", rule: "log-name" });
    expect(
      findMemoryAdmissionViolation({
        name: "Record: proxy retry for gh TLS timeout",
        content: "Retry gh through the proxy once when TLS hangs.",
      }),
    ).toMatchObject({ field: "name", rule: "log-name" });
    expect(
      findMemoryAdmissionViolation({
        name: "TLS timeout retry workflow",
        description: "工作流记录",
        content: "2026-12-22 用户逐轮确认：TLS 超时后走代理重试一次。",
      }),
    ).toMatchObject({ field: "content", rule: "calendar-date", match: "2026-12-22" });
    expect(
      findMemoryAdmissionViolation({
        name: "TLS timeout retry workflow",
        content: "该流程于 2026年12月22日 确认。",
      }),
    ).toMatchObject({ field: "content", rule: "calendar-date", match: "2026年12月22日" });
    expect(
      findMemoryAdmissionViolation({
        name: "TLS timeout retry workflow",
        content: "证据：gh 请求超时后重试一次即可恢复。",
      }),
    ).toMatchObject({ field: "content", rule: "session-narrative" });
    expect(
      findMemoryAdmissionViolation({
        name: "TLS timeout retry workflow",
        description: "用户逐轮确认的口径",
        content: "Retry gh through the proxy once when TLS hangs.",
      }),
    ).toMatchObject({ field: "description", rule: "session-narrative" });
    expect(
      findMemoryAdmissionViolation({
        name: "TLS timeout retry workflow",
        content: "In this session we found that gh hangs without the proxy.",
      }),
    ).toMatchObject({ field: "content", rule: "session-narrative" });
  });

  it("treats evidence labels as sections only at the start of a line", () => {
    expect(
      findMemoryAdmissionViolation({
        name: "Completion requires passing checks",
        description: "Check completion rule",
        content: "不能仅凭提交成功判断检查通过的证据：要运行完整校验并读取结果。",
      }),
    ).toBeUndefined();
    expect(
      findMemoryAdmissionViolation({
        name: "Completion requires passing checks",
        description: "Check completion rule",
        content: "Report the evidence: logs, tests and command output.",
      }),
    ).toBeUndefined();
    expect(
      findMemoryAdmissionViolation({
        name: "Completion requires passing checks",
        content: "A rule.\n- **证据：** gh 请求超时后重试一次即可恢复。",
      }),
    ).toMatchObject({ field: "content", rule: "session-narrative" });
    expect(
      findMemoryAdmissionViolation({
        name: "Completion requires passing checks",
        content: "A rule.\n## Evidence: gh retries once after a timeout.",
      }),
    ).toMatchObject({ field: "content", rule: "session-narrative" });
  });

  it("skips name checks only when an existing entry keeps its name", () => {
    const legacy = {
      name: "记录 gh TLS 超时走代理重试的工作流",
      description: "Proxy retry workflow",
      content: "Retry gh through the proxy once when TLS hangs.",
    };
    expect(findMemoryAdmissionViolation(legacy)).toMatchObject({
      field: "name",
      rule: "log-name",
    });
    expect(findMemoryAdmissionViolation(legacy, { existingName: true })).toBeUndefined();
    expect(
      findMemoryAdmissionViolation(
        { name: "TLS retry rule 2026-12-22", content: "Retry gh through the proxy once." },
        { existingName: true },
      ),
    ).toBeUndefined();
    expect(
      findMemoryAdmissionViolation(
        { ...legacy, content: "2026-12-22 retry gh through the proxy once." },
        { existingName: true },
      ),
    ).toMatchObject({ field: "content", rule: "calendar-date" });
    expect(
      findMemoryAdmissionViolation(
        { ...legacy, description: "User confirmed this round" },
        { existingName: true },
      ),
    ).toMatchObject({ field: "description", rule: "session-narrative" });
  });

  it("describes each violation with a teachable reason", () => {
    expect(
      describeMemoryAdmissionViolation({
        field: "name",
        rule: "log-name",
        match: "Record:",
      }),
    ).toBe('name starts with a note-taking label ("Record:")');
    expect(
      describeMemoryAdmissionViolation({
        field: "content",
        rule: "calendar-date",
        match: "2026-12-22",
      }),
    ).toBe('content contains the calendar date "2026-12-22"');
    expect(
      describeMemoryAdmissionViolation({
        field: "description",
        rule: "session-narrative",
        match: "证据：",
      }),
    ).toBe('description contains session-log phrasing ("证据：")');
  });
});
