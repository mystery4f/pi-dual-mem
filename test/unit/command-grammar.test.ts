/**
 * Direct tests for the `/dual-mem` argument grammar and completion helpers.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import {
  COMMAND_USAGE,
  dreamRoundRequestError,
  isKnownShowTarget,
  isValidCapturesArgs,
  joinRequestText,
  parseCommandArgs,
  parseDomainNewArgs,
  parseFeedbackLimit,
  parseLogLimit,
} from "../../src/commands/memory-grammar.js";
import { DREAM_ROUND_REQUEST_MAX_CHARS } from "../../src/dream-journal.js";

describe("parseCommandArgs", () => {
  it("defaults to status for an empty or whitespace-only line", () => {
    expect(parseCommandArgs("")).toEqual({ action: "status", parts: [] });
    expect(parseCommandArgs("   ")).toEqual({ action: "status", parts: [] });
  });

  it("trims edges and splits on whitespace", () => {
    expect(parseCommandArgs("  show   rust  ")).toEqual({
      action: "show",
      parts: ["show", "rust"],
    });
  });
});

describe("dreamRoundRequestError", () => {
  it("accepts a request at the cap and rejects one character over it", () => {
    expect(dreamRoundRequestError("x".repeat(DREAM_ROUND_REQUEST_MAX_CHARS))).toBeUndefined();
    expect(dreamRoundRequestError("x".repeat(DREAM_ROUND_REQUEST_MAX_CHARS + 1))).toBe(
      `Dream round request must be at most ${DREAM_ROUND_REQUEST_MAX_CHARS} characters.`,
    );
  });

  it("rejects every reserved delimiter tag", () => {
    for (const tag of ["<memory-data>", "</memory-data>", "<round-request>", "</round-request>"]) {
      expect(dreamRoundRequestError(`keep ${tag} out`)).toBe(
        `Dream round request cannot contain the reserved tag ${tag}.`,
      );
    }
  });
});

describe("limit parsing", () => {
  it("parses positive log limits with a default of 10", () => {
    expect(parseLogLimit(undefined)).toBe(10);
    expect(parseLogLimit("3")).toBe(3);
    for (const invalid of ["0", "-1", "1.5", "abc", ""]) {
      expect(parseLogLimit(invalid)).toBeUndefined();
    }
  });

  it("parses feedback limits between 1 and 50 with a default of 10", () => {
    expect(parseFeedbackLimit(undefined)).toBe(10);
    expect(parseFeedbackLimit("1")).toBe(1);
    expect(parseFeedbackLimit("50")).toBe(50);
    for (const invalid of ["0", "51", "1.5", "abc", ""]) {
      expect(parseFeedbackLimit(invalid)).toBeUndefined();
    }
  });
});

describe("subcommand argument shapes", () => {
  it("accepts only the captures forms", () => {
    expect(isValidCapturesArgs([])).toBe(true);
    expect(isValidCapturesArgs(["clear"])).toBe(true);
    expect(isValidCapturesArgs(["clear", "archive"])).toBe(true);
    expect(isValidCapturesArgs(["clear", "archive", "extra"])).toBe(false);
    expect(isValidCapturesArgs(["clear", "other"])).toBe(false);
    expect(isValidCapturesArgs(["list"])).toBe(false);
  });

  it("parses domain new with a multi-word description", () => {
    expect(parseDomainNewArgs(["domain", "new", "rust", "Rust", "language"])).toEqual({
      name: "rust",
      description: "Rust language",
    });
    expect(parseDomainNewArgs(["domain", "new", "rust"])).toBeUndefined();
    expect(parseDomainNewArgs(["domain", "other", "rust", "desc"])).toBeUndefined();
  });

  it("joins remaining request tokens and trims them", () => {
    expect(joinRequestText(["tighten", "the", "docs"])).toBe("tighten the docs");
    expect(joinRequestText([])).toBe("");
  });

  it("recognizes built-in and configured show targets", () => {
    expect(isKnownShowTarget("all", [])).toBe(true);
    expect(isKnownShowTarget("profile", [])).toBe(true);
    expect(isKnownShowTarget("global", [])).toBe(true);
    expect(isKnownShowTarget("self", [])).toBe(true);
    expect(isKnownShowTarget("rust", ["rust"])).toBe(true);
    expect(isKnownShowTarget("rust", [])).toBe(false);
  });

  it("exports the full usage line with every subcommand", () => {
    expect(COMMAND_USAGE.startsWith("Usage: /dual-mem status [reset]")).toBe(true);
    expect(COMMAND_USAGE).toContain("/dual-mem config-fill");
    expect(COMMAND_USAGE).toContain("/dual-mem dream-view [full|light]");
    expect(COMMAND_USAGE).toContain("/dual-mem feedback [n]");
    expect(COMMAND_USAGE).not.toContain("confirm");
  });
});
