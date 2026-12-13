/**
 * Renderer contract tests for the four `dual_mem_` tool cards.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import type { MemoryStore } from "../../src/store.js";
import { createDeleteTool } from "../../src/tools/delete.js";
import { createMoveTool } from "../../src/tools/move.js";
import { createReadTool } from "../../src/tools/read.js";
import { createUpsertTool } from "../../src/tools/upsert.js";

const theme = {
  fg: (_color: string, text: string) => text,
} as unknown as Theme;

const store = {} as MemoryStore;

const upsertTool = createUpsertTool({ globalStore: store });
const deleteTool = createDeleteTool({ globalStore: store });
const readTool = createReadTool({ globalStore: store });
const moveTool = createMoveTool({ globalStore: store });

function renderCall(
  tool: ToolDefinition,
  args: unknown,
  width: number,
  expanded = false,
): string[] {
  const render = tool.renderCall;
  if (render === undefined) throw new Error(`${tool.name} has no renderCall`);
  const component = render(args as never, theme, { expanded } as never);
  return [...component.render(width)];
}

function renderResult(
  tool: ToolDefinition,
  details: unknown,
  width: number,
  expanded = false,
): string[] {
  const render = tool.renderResult;
  if (render === undefined) throw new Error(`${tool.name} has no renderResult`);
  const result = {
    content: [{ type: "text", text: "result" }],
    details,
    ...(typeof details === "object" && details !== null && "ok" in details && details.ok === false
      ? { isError: true }
      : {}),
  };
  const component = render(result as never, { expanded, isPartial: false } as never, theme, {
    expanded,
    args: {},
  } as never);
  return [...component.render(width)];
}

function text(lines: readonly string[]): string {
  return lines.join("\n");
}

function expectFits(lines: readonly string[], width: number): void {
  for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
}

describe("dual_mem tool cards", () => {
  it("registers the self render shell on every dual_mem tool", () => {
    for (const tool of [upsertTool, deleteTool, readTool, moveTool])
      expect(tool.renderShell).toBe("self");
  });
  it("renders the upsert title with scope and category badges", () => {
    const output = text(
      renderCall(
        upsertTool,
        {
          scope: "global",
          category: "preference",
          content: "Use pnpm for all package operations.",
        },
        80,
      ),
    );
    expect(output).toContain("dual_mem_upsert");
    expect(output).toContain("[global]");
    expect(output).toContain("[preference]");
    expect(output).toContain("Use pnpm for all package operations.");
    expect(output).not.toContain('"scope"');
  });

  it("renders delete as keyword matching and adds the deleted category on success", () => {
    const call = text(renderCall(deleteTool, { scope: "project", query: "report API 202" }, 80));
    expect(call).toContain("dual_mem_delete");
    expect(call).toContain("[project]");
    expect(call).toContain("Keyword match");

    const result = text(
      renderResult(
        deleteTool,
        {
          ok: true,
          scope: "global",
          message: "Deleted",
          deleted: { category: "gotcha", content: "The report API returns 202." },
          usage: 44,
          charLimit: 8_000,
        },
        80,
        true,
      ),
    );
    expect(result).toContain("[gotcha]");
    expect(result).toContain("The report API returns 202.");
    expect(result).toContain("Deleted");
  });

  it("shows both when read omits scope and lists entry counts in the summary", () => {
    const call = text(renderCall(readTool, {}, 80));
    expect(call).toContain("dual_mem_read");
    expect(call).toContain("[both]");
    expect(call).toContain("Read long-term memory");

    const result = text(
      renderResult(
        readTool,
        {
          ok: true,
          scope: "both",
          message: "",
          stores: [
            {
              scope: "global",
              path: "/data/global/MEMORY.md",
              entries: [
                { category: "preference", content: "use pnpm", line: 1 },
                { category: "gotcha", content: "API 202", line: 2 },
              ],
              usage: 1_204,
              charLimit: 8_000,
              invalid: 0,
            },
            {
              scope: "project",
              path: "/data/project/MEMORY.md",
              entries: [],
              usage: 0,
              charLimit: 12_000,
              invalid: 0,
            },
          ],
        },
        80,
        true,
      ),
    );
    expect(result).toContain("global · 2 entries");
    expect(result).toContain("Read");
    expect(result).toContain("project · 0 entries");
    expect(result).toContain("[preference] use pnpm");
    expect(result).toContain("[gotcha] API 202");
  });

  it("keeps empty and long content within 80 and 120 columns without raw JSON", () => {
    for (const width of [80, 120]) {
      const empty = renderCall(
        upsertTool,
        { scope: "global", category: "workflow", content: "" },
        width,
      );
      const long = renderCall(
        upsertTool,
        { scope: "global", category: "workflow", content: "x".repeat(500) },
        width,
      );
      const deleteCall = renderCall(
        deleteTool,
        { scope: "project", query: "x".repeat(300) },
        width,
      );
      const readCall = renderCall(readTool, {}, width);
      for (const lines of [empty, long, deleteCall, readCall]) {
        expectFits(lines, width);
        expect(text(lines)).not.toContain('"content"');
      }
      expect(text(empty)).toContain("(empty)");
      expect(text(long)).toContain("…");
    }
  });

  it("shows unsaved and candidates before expansion for write errors", () => {
    const output = text(
      renderResult(
        upsertTool,
        {
          ok: false,
          scope: "global",
          category: "gotcha",
          message: 'No entry contains "pnpm". The file is unchanged.',
          candidates: ["1. - [gotcha] use pnpm in CI", "2. - [preference] use pnpm always"],
        },
        80,
      ),
    );
    expect(output).toContain("Not saved");
    expect(output).toContain("Candidates:");
    expect(output).toContain("use pnpm in CI");
    expect(output).toContain("use pnpm always");
  });

  it("renders move with both scopes and the moved category", () => {
    const call = text(
      renderCall(moveTool, { from: "project", to: "global", query: "use pnpm" }, 80),
    );
    expect(call).toContain("dual_mem_move");
    expect(call).toContain("project→global");
    expect(call).toContain("use pnpm");

    const result = text(
      renderResult(
        moveTool,
        {
          ok: true,
          from: "project",
          to: "global",
          message: "Moved",
          category: "preference",
          content: "use pnpm",
          sourceUsage: 1,
          sourceCharLimit: 12_000,
          targetUsage: 2,
          targetCharLimit: 8_000,
        },
        80,
        true,
      ),
    );
    expect(result).toContain("project→global");
    expect(result).toContain("[preference]");
    expect(result).toContain("Moved");
  });

  it("shows unsaved for a capacity rejection in the default compact state and expands the reason", () => {
    const details = {
      ok: false,
      scope: "global",
      category: "preference",
      message:
        "Memory not saved: this entry would use 9,000 characters, over the 8,000-character limit (currently 7,900). The memory file is unchanged.",
      candidates: ["1. - [preference] existing entry"],
    };
    const compact = text(renderResult(upsertTool, details, 80, false));
    expect(compact).toContain("Not saved");
    expect(compact).toContain("Candidates:");
    expect(compact).toContain("existing entry");

    const expanded = text(renderResult(upsertTool, details, 80, true));
    expect(expanded).toContain("Reason:");
    expect(expanded).toContain("9,000");
  });

  it("fits every card variant at 80 and 120 columns", () => {
    const variants: Array<{ lines: string[]; width: number }> = [];
    for (const width of [80, 120]) {
      variants.push({
        width,
        lines: renderCall(
          upsertTool,
          { scope: "global", category: "preference", content: "Use pnpm.", replaces: "npm" },
          width,
          true,
        ),
      });
      variants.push({
        width,
        lines: renderResult(
          upsertTool,
          {
            ok: true,
            scope: "project",
            category: "architecture",
            action: "added",
            message: "Saved",
            content: "Uses vitest.",
            usage: 123,
            charLimit: 12_000,
          },
          width,
          true,
        ),
      });
      variants.push({
        width,
        lines: renderResult(
          deleteTool,
          {
            ok: false,
            scope: "global",
            message: "Ambiguous query.",
            candidates: ["1. - [gotcha] a", "2. - [convention] b"],
          },
          width,
          false,
        ),
      });
      variants.push({
        width,
        lines: renderResult(
          readTool,
          {
            ok: false,
            scope: "both",
            message: "unavailable",
            stores: [
              {
                scope: "global",
                path: "/data/global/MEMORY.md",
                entries: [],
                usage: 0,
                charLimit: 8_000,
                invalid: 0,
                error: "cannot read",
              },
            ],
          },
          width,
          true,
        ),
      });
    }
    for (const variant of variants) expectFits(variant.lines, variant.width);
  });
});
