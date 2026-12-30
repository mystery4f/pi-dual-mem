/**
 * Unit tests for the shared display-text primitives: display-width clipping,
 * one-line whitespace policies and character-budget truncation.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import {
  clipWidth,
  oneLine,
  sanitizeDisplayText,
  sanitizeTerminalText,
  truncate,
} from "../../src/display-text.js";

describe("sanitizeDisplayText", () => {
  it("strips terminal sequences and control characters while keeping newlines", () => {
    expect(sanitizeDisplayText("red\x1b[31m!\x1b[0m\nblue\u0007")).toBe("red!\nblue ");
    expect(sanitizeDisplayText("one\r\ntwo\rthree")).toBe("one\ntwo\nthree");
  });
});

describe("sanitizeTerminalText", () => {
  it("strips DEC private-mode sequences, bidi controls and unterminated introducers", () => {
    expect(
      sanitizeTerminalText(
        "\u001b[?1049hhide\u001b[?1049l\u001b]0;title\u0007\u202ereversed\u001b]open",
      ),
    ).toBe("hidereversed]open");
    expect(sanitizeTerminalText("a\u0007b\tc")).toBe("ab\tc");
  });
});

describe("clipWidth", () => {
  it("returns text unchanged when it fits and clips with an ellipsis when it does not", () => {
    expect(clipWidth("abc", 3)).toBe("abc");
    const clipped = clipWidth("abcdef", 4);
    expect(stripTerminalSequences(clipped)).toBe("abc…");
    expect(visibleWidth(clipped)).toBe(4);
  });

  it("counts CJK characters and emoji by display width instead of code units", () => {
    const cjk = clipWidth("你好世界", 5);
    expect(stripTerminalSequences(cjk)).toBe("你好…");
    expect(visibleWidth(cjk)).toBe(5);
    expect(clipWidth("你好世界", 8)).toBe("你好世界");

    const emoji = clipWidth("a😀b", 2);
    expect(stripTerminalSequences(emoji)).toBe("a…");
    expect(visibleWidth(emoji)).toBe(2);
  });

  it("floors fractional widths and keeps at least one column", () => {
    expect(stripTerminalSequences(clipWidth("abcdef", 3.9))).toBe("ab…");
    expect(stripTerminalSequences(clipWidth("abc", 0))).toBe("…");
    expect(stripTerminalSequences(clipWidth("abc", -2))).toBe("…");
  });

  it("preserves ANSI styling while measuring only visible text", () => {
    const clipped = clipWidth("\x1b[31mabcdef\x1b[0m", 4);
    expect(stripTerminalSequences(clipped)).toBe("abc…");
    expect(visibleWidth(clipped)).toBe(4);
    expect(clipped).toContain("\x1b[31m");
  });
});

describe("oneLine", () => {
  it("collapses every whitespace run by default", () => {
    expect(oneLine("  one\t two\nthree  ")).toBe("one two three");
    expect(oneLine("a  b")).toBe("a b");
  });

  it("can sanitize and collapse only whitespace around line breaks", () => {
    const pending = { sanitize: true, whitespace: "line-breaks" } as const;
    expect(oneLine("\x1b[31mred\x1b[0m \n  blue\u0007 ", pending)).toBe("red blue");
    expect(oneLine("a  b", pending)).toBe("a  b");
  });

  it("can replace line breaks while preserving other spacing", () => {
    const review = { whitespace: "newlines" } as const;
    expect(oneLine("a  b\r\nc", review)).toBe("a  b c");
    expect(oneLine("a\rb\r\nc", review)).toBe("a b c");
  });
});

describe("truncate", () => {
  it("keeps text within the character budget with a Unicode ellipsis", () => {
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abcd", 4)).toBe("abcd");
    expect(truncate("abcdefghij", 1)).toBe("…");
  });

  it("supports an ASCII ellipsis", () => {
    expect(truncate("abcdef", 4, { ellipsis: "..." })).toBe("a...");
    expect(truncate("abcdef", 6, { ellipsis: "..." })).toBe("abcdef");
  });

  it("counts CJK characters as UTF-16 code units like String#length", () => {
    expect(truncate("你好世界", 3)).toBe("你好…");
  });

  it("hard-clips without a suffix when the budget cannot fit the ellipsis", () => {
    const options = { ellipsis: "...", clipWhenNoRoom: true } as const;
    expect(truncate("abcdef", 4, options)).toBe("a...");
    expect(truncate("abcdef", 3, options)).toBe("abc");
    expect(truncate("abcdef", 0, options)).toBe("");
    expect(truncate("abc", 3, options)).toBe("abc");
  });

  it("handles non-positive budgets without throwing", () => {
    expect(truncate("abc", 0)).toBe("…");
    expect(truncate("", 0)).toBe("");
    expect(truncate("abc", -5)).toBe("…");
  });
});
