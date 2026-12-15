import { describe, expect, it } from "vitest";
import { displayMemoryPath } from "../../src/commands/memory.js";
import { memorySections, renderSectionsForPrompt } from "../../src/injection.js";
import { MEMORY_CATEGORIES, parseMemory } from "../../src/memory.js";

describe("parseMemory", () => {
  it("parses all six categories", () => {
    const text = MEMORY_CATEGORIES.map((category, index) => `- [${category}] value ${index}`).join(
      "\n",
    );
    const parsed = parseMemory(text);
    expect(parsed.invalid).toEqual([]);
    expect(parsed.entries.map((entry) => entry.category)).toEqual([...MEMORY_CATEGORIES]);
  });

  it("treats CRLF and BOM like LF", () => {
    const parsed = parseMemory("\uFEFF- [preference] pnpm\r\n- [gotcha] case-sensitive\r\n");
    expect(parsed.entries).toEqual([
      { category: "preference", content: "pnpm", line: 1 },
      { category: "gotcha", content: "case-sensitive", line: 2 },
    ]);
  });

  it("reports invalid lines without dropping valid entries", () => {
    const parsed = parseMemory("- [unknown] x\nplain text\n- [preference] ok");
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.invalid.map((line) => line.line)).toEqual([1, 2]);
  });
});

describe("renderSectionsForPrompt", () => {
  it("renders sections in pi's tag format and joins them with blank lines", () => {
    const sections = memorySections({ global: "g", domains: "p" });
    const rendered = renderSectionsForPrompt(sections);
    expect(rendered.startsWith("<dual-mem-global>\ng\n</dual-mem-global>\n\n")).toBe(true);
    expect(rendered).toContain("<dual-mem-domains>\np\n</dual-mem-domains>");
    expect(rendered.endsWith("<dual-mem-guidance>\n")).toBe(false);
    expect(rendered.endsWith("</dual-mem-guidance>")).toBe(true);
    expect(rendered.match(/<dual-mem-guidance>/g)).toHaveLength(1);
  });

  it("skips empty sections while keeping order", () => {
    const rendered = renderSectionsForPrompt(memorySections({ global: "", domains: "p" }));
    expect(rendered.startsWith("<dual-mem-domains>")).toBe(true);
    expect(rendered).not.toContain("<dual-mem-global>");
    expect(rendered).toContain("</dual-mem-domains>\n\n<dual-mem-guidance>");
  });
});

describe("displayMemoryPath", () => {
  it("shortens the home prefix and uses forward slashes", () => {
    const home = "C:\\Users\\Administrator";
    expect(displayMemoryPath("C:\\Users\\Administrator\\.pi\\agent\\dual-mem", home)).toBe(
      "~/.pi/agent/dual-mem",
    );
    expect(displayMemoryPath("/home/me/.pi/agent/dual-mem", "/home/me")).toBe(
      "~/.pi/agent/dual-mem",
    );
    expect(displayMemoryPath("/tmp/dual-mem", "/home/me")).toBe("/tmp/dual-mem");
    expect(displayMemoryPath("/home/me", "/home/me")).toBe("~");
  });
});
