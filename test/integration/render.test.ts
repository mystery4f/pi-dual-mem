/**
 * Renderer contract tests for the four `dual_mem_` tool cards. v3 cards show
 * the memory location badge: `global`, `self`, or a shared domain name.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import type { DomainStores } from "../../src/domain-stores.js";
import { createDeleteTool } from "../../src/tools/delete.js";
import { createMoveTool } from "../../src/tools/move.js";
import { createReadTool } from "../../src/tools/read.js";
import { createUpsertTool } from "../../src/tools/upsert.js";

const theme = {
  fg: (_color: string, text: string) => text,
} as unknown as Theme;

const domainStores = {} as DomainStores;

const upsertTool = createUpsertTool({ domainStores });
const deleteTool = createDeleteTool({ domainStores });
const readTool = createReadTool({ domainStores });
const moveTool = createMoveTool({ domainStores });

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
  it("renders the upsert title with location and category badges", () => {
    const output = text(
      renderCall(
        upsertTool,
        {
          scope: "global",
          category: "preference",
          name: "use pnpm",
          content: "Use pnpm for all package operations.",
        },
        80,
      ),
    );
    expect(output).toContain("dual_mem_upsert");
    expect(output).toContain("[global]");
    expect(output).toContain("[preference]");
    expect(output).toContain("use pnpm");
    expect(output).not.toContain('"scope"');
  });

  it("labels the entry name and description on the upsert card", () => {
    const call = text(
      renderCall(
        upsertTool,
        {
          scope: "global",
          category: "preference",
          name: "use pnpm",
          description: "Package manager hint",
          content: "Use pnpm for all package operations.",
        },
        80,
      ),
    );
    expect(call).toContain("Name: use pnpm");
    expect(call).toContain("Description: Package manager hint");
    expect(call).not.toContain("Content:");

    const details = {
      ok: true,
      location: "global",
      category: "preference",
      name: "use pnpm",
      description: "Package manager hint",
      action: "replaced",
      message: "Updated",
      content: "Use pnpm for all package operations.",
      usage: 184,
    };
    const compact = text(renderResult(upsertTool, details, 80, false));
    expect(compact).toContain("Updated");
    expect(compact).toContain("Name: use pnpm");
    expect(compact).toContain("Description: Package manager hint");
    expect(compact).not.toContain("Content:");
    expect(compact).not.toContain("Index usage:");

    const expanded = text(renderResult(upsertTool, details, 80, true));
    expect(expanded).toContain("Content: Use pnpm for all package operations.");
    expect(expanded).toContain("Index usage: 184 characters");
  });

  it("omits the description line when the written entry has none and keeps the failure shape", () => {
    const withoutDescription = text(
      renderResult(
        upsertTool,
        {
          ok: true,
          location: "global",
          category: "preference",
          name: "use pnpm",
          action: "added",
          message: "Saved",
          content: "Use pnpm for all package operations.",
          usage: 184,
        },
        80,
        false,
      ),
    );
    expect(withoutDescription).toContain("Name: use pnpm");
    expect(withoutDescription).not.toContain("Description:");

    const failure = text(
      renderResult(
        upsertTool,
        {
          ok: false,
          location: "global",
          category: "preference",
          name: "too long",
          message: "The body is too long.",
        },
        80,
        true,
      ),
    );
    expect(failure).toContain("Not saved");
    expect(failure).toContain("The body is too long.");
    expect(failure).toContain("Reason: The body is too long.");
    expect(failure).not.toContain("Name:");
    expect(failure).not.toContain("Description:");
  });

  it("shows domain:self when the domain is omitted or self, and the shared name when given", () => {
    const omitted = text(
      renderCall(
        upsertTool,
        { category: "architecture", name: "rtk lint", content: "two steps" },
        80,
      ),
    );
    expect(omitted).toContain("[domain:self]");

    const shared = text(
      renderCall(
        upsertTool,
        {
          scope: "domain",
          domain: "pi-plugin",
          category: "convention",
          name: "prefix names",
          content: "Prefix external names with the plugin name.",
        },
        80,
      ),
    );
    expect(shared).toContain("[domain:pi-plugin]");
    expect(shared).not.toContain("[domain:self]");
  });

  it("renders delete with the location badge and adds the deleted category on success", () => {
    const call = text(renderCall(deleteTool, { domain: "pi-plugin", name: "report API 202" }, 80));
    expect(call).toContain("dual_mem_delete");
    expect(call).toContain("[domain:pi-plugin]");
    expect(call).toContain("Name match");

    const result = text(
      renderResult(
        deleteTool,
        {
          ok: true,
          location: "global",
          message: "Deleted",
          deleted: {
            name: "report API 202",
            category: "gotcha",
            body: "The report API returns 202.",
          },
        },
        80,
        true,
      ),
    );
    expect(result).toContain("[gotcha]");
    expect(result).toContain("The report API returns 202.");
    expect(result).toContain("Deleted");
  });

  it("shows all libraries when read omits scope and lists entry counts in the summary", () => {
    const call = text(renderCall(readTool, {}, 80));
    expect(call).toContain("dual_mem_read");
    expect(call).toContain("[all]");

    const result = text(
      renderResult(
        readTool,
        {
          ok: true,
          message: "",
          libraries: [
            {
              location: "global",
              path: "/data/global/entries",
              entries: [
                {
                  name: "use pnpm",
                  type: "preference",
                  body: "use pnpm",
                  description: "use pnpm",
                  createdAt: "2026-01-01T00:00:00.000Z",
                },
                {
                  name: "API 202",
                  type: "gotcha",
                  body: "API 202",
                  description: "API 202",
                  createdAt: "2026-01-01T00:00:00.000Z",
                },
              ],
              indexUsage: 40,
              invalid: 0,
            },
            {
              location: "self",
              path: "/data/domains/self/local/entries",
              entries: [],
              indexUsage: 0,
              invalid: 0,
            },
            {
              location: "pi-plugin",
              path: "/data/domains/shared/pi-plugin/entries",
              entries: [],
              indexUsage: 0,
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
    expect(result).toContain("self · 0 entries");
    expect(result).toContain("pi-plugin · 0 entries");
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
      const deleteCall = renderCall(deleteTool, { scope: "domain", query: "x".repeat(300) }, width);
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
          location: "global",
          category: "gotcha",
          name: "pnpm",
          message: 'No entry matches "pnpm". The library is unchanged.',
          candidates: ["1. use pnpm in CI", "2. use pnpm always"],
        },
        80,
      ),
    );
    expect(output).toContain("Not saved");
    expect(output).toContain("Candidates:");
    expect(output).toContain("use pnpm in CI");
    expect(output).toContain("use pnpm always");
  });

  it("renders move with both locations and the moved category", () => {
    const call = text(renderCall(moveTool, { from: "self", to: "global", name: "use pnpm" }, 80));
    expect(call).toContain("dual_mem_move");
    expect(call).toContain("self→global");
    expect(call).toContain("use pnpm");

    const result = text(
      renderResult(
        moveTool,
        {
          ok: true,
          from: "pi-plugin",
          to: "global",
          message: "Moved",
          name: "prefix names",
          category: "preference",
          content: "use pnpm",
        },
        80,
        true,
      ),
    );
    expect(result).toContain("pi-plugin→global");
    expect(result).toContain("[preference]");
    expect(result).toContain("Moved");
  });

  it("shows unsaved for a rejected write in the default compact state and expands the reason", () => {
    const details = {
      ok: false,
      location: "global",
      category: "preference",
      name: "too long",
      message:
        "The body is 4,001 characters, over the 4,000-character limit. The library is unchanged.",
      candidates: ["1. existing entry"],
    };
    const compact = text(renderResult(upsertTool, details, 80, false));
    expect(compact).toContain("Not saved");
    expect(compact).toContain("Candidates:");
    expect(compact).toContain("existing entry");

    const expanded = text(renderResult(upsertTool, details, 80, true));
    expect(expanded).toContain("Reason:");
    expect(expanded).toContain("4,001");
  });

  it("fits every card variant at 80 and 120 columns", () => {
    const variants: Array<{ lines: string[]; width: number }> = [];
    for (const width of [80, 120]) {
      variants.push({
        width,
        lines: renderCall(
          upsertTool,
          {
            scope: "domain",
            domain: "pi-plugin",
            category: "preference",
            name: "Use pnpm.",
            content: "Use pnpm.",
          },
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
            location: "self",
            category: "architecture",
            name: "Uses vitest",
            action: "added",
            message: "Saved",
            content: "Uses vitest.",
            usage: 123,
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
            location: "global",
            message: "Ambiguous query.",
            candidates: ["1. a", "2. b"],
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
            message: "unavailable",
            libraries: [
              {
                location: "global",
                path: "/data/global/entries",
                entries: [],
                indexUsage: 0,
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
