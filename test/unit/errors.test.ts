/**
 * Shared error normalization: message extraction and non-Error code reads.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { errorCode, errorMessage, errorText } from "../../src/errors.js";

describe("error normalization", () => {
  it("returns the message of an Error instance", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
    expect(errorText(new TypeError("bad type"))).toBe("bad type");
  });

  it("stringifies values that are not Error instances", () => {
    expect(errorText("plain failure")).toBe("plain failure");
    expect(errorText(42)).toBe("42");
    expect(errorText(undefined)).toBe("undefined");
    expect(errorText(null)).toBe("null");
    expect(errorText({ toString: () => "custom" })).toBe("custom");
  });

  it("keeps errorMessage as an alias with identical behavior", () => {
    expect(errorMessage).toBe(errorText);
    expect(errorMessage(new Error("same"))).toBe("same");
    expect(errorMessage("same")).toBe("same");
  });

  it("reads a string code from an object error", () => {
    const error = Object.assign(new Error("missing"), { code: "ENOENT" });
    expect(errorCode(error)).toBe("ENOENT");
    expect(errorCode({ code: "EACCES" })).toBe("EACCES");
  });

  it("stringifies non-string code values", () => {
    expect(errorCode({ code: 13 })).toBe("13");
    expect(errorCode({ code: null })).toBe("null");
  });

  it("returns undefined when no code is present", () => {
    expect(errorCode(new Error("no code"))).toBeUndefined();
    expect(errorCode({})).toBeUndefined();
    expect(errorCode("ENOENT")).toBeUndefined();
    expect(errorCode(null)).toBeUndefined();
    expect(errorCode(undefined)).toBeUndefined();
  });
});
