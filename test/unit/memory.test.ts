import { describe, expect, it } from "vitest";
import {
  memorySections,
  neutralizeClosingTags,
  renderMemorySection,
  renderSectionsForPrompt,
} from "../../src/injection.js";
import {
  formatEntry,
  MEMORY_CATEGORIES,
  parseMemory,
  sortEntriesForInjection,
} from "../../src/memory.js";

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

describe("sortEntriesForInjection", () => {
  it("sorts by fixed category order and keeps file order inside a category", () => {
    const parsed = parseMemory(
      ["- [workflow] w1", "- [preference] p1", "- [preference] p2", "- [decision] d1"].join("\n"),
    );
    expect(sortEntriesForInjection(parsed.entries).map(formatEntry)).toEqual([
      "- [preference] p1",
      "- [preference] p2",
      "- [decision] d1",
      "- [workflow] w1",
    ]);
  });
});

describe("renderMemorySection", () => {
  it("neutralizes only section closing tags", () => {
    expect(neutralizeClosingTags("List<T> and 2>&1 and </global_memory>")).toBe(
      "List<T> and 2>&1 and &lt;/global_memory&gt;",
    );
    expect(neutralizeClosingTags("a </project_memory> b")).toBe("a &lt;/project_memory&gt; b");
  });

  it("renders an empty section as an empty string", () => {
    expect(renderMemorySection([])).toBe("");
  });
});

describe("renderSectionsForPrompt", () => {
  it("renders sections in pi's tag format and joins them with blank lines", () => {
    const sections = memorySections({ global: "g", project: "p" });
    const rendered = renderSectionsForPrompt(sections);
    expect(rendered.startsWith("<global_memory>\ng\n</global_memory>\n\n")).toBe(true);
    expect(rendered).toContain("<project_memory>\np\n</project_memory>");
    expect(rendered.endsWith("<memory_guidance>\n")).toBe(false);
    expect(rendered.endsWith("</memory_guidance>")).toBe(true);
    expect(rendered.match(/<memory_guidance>/g)).toHaveLength(1);
  });

  it("skips empty sections while keeping order", () => {
    const rendered = renderSectionsForPrompt(memorySections({ global: "", project: "p" }));
    expect(rendered.startsWith("<project_memory>")).toBe(true);
    expect(rendered).not.toContain("<global_memory>");
    expect(rendered).toContain("</project_memory>\n\n<memory_guidance>");
  });
});
