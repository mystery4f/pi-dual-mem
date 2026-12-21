/**
 * Unit tests for the recall card renderer and persisted-data normalization.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import {
  normalizeRecallCardData,
  type RecallCardData,
  renderRecallCard,
} from "../../src/ui/recall-card.js";

const theme = { fg: (_color: string, text: string) => text } as never;

const sample: RecallCardData = {
  query: "pnpm install",
  confirmed: [
    {
      library: "global",
      name: "Use pnpm",
      description: "prefer pnpm for installs",
      category: "gotcha",
      snippet: "npm install --frozen-lockfile",
    },
    {
      library: "agent-conventions",
      name: "PR language",
      description: "Chinese titles",
      snippet: "提交 PR 用中文",
    },
  ],
  confirmedTotal: 5,
  pending: [
    {
      operationCount: 2,
      label: "upsert global:pnpm",
      category: "convention",
      detail: "pending pnpm proposal",
    },
  ],
  pendingTotal: 3,
  truncated: true,
};

function render(data: RecallCardData, width: number, expanded: boolean): string {
  return renderRecallCard(data, expanded, theme).render(width).join("\n");
}

describe("recall card", () => {
  it("renders a compact collapsed card with counts, query and item names", () => {
    const plain = render(sample, 100, false);
    const lines = plain.split("\n");
    expect(lines.every((line) => visibleWidth(line) <= 100)).toBe(true);
    expect(plain).toContain("Memory recall · 2 of 5 recalled · 1 of 3 pending");
    expect(plain).toContain("query: pnpm install");
    expect(plain).toContain("Use pnpm");
    expect(plain).toContain("[global]");
    expect(plain).toContain("[gotcha]");
    expect(plain).toContain("! upsert global:pnpm [convention] · 2 ops");
    expect(plain).not.toContain("prefer pnpm for installs");
    expect(plain).not.toContain("pending pnpm proposal");
  });

  it("renders descriptions, snippets and pending details only when expanded", () => {
    const plain = render(sample, 120, true);
    expect(plain).toContain("prefer pnpm for installs");
    expect(plain).toContain("npm install --frozen-lockfile");
    expect(plain).toContain("Pending — not approved memory");
    expect(plain).toContain("pending pnpm proposal");
    expect(plain).not.toContain("<dual-mem-recall");
    expect(plain).not.toContain("injected block");
    expect(plain).not.toContain("truncated");
  });

  it("normalizes legacy card data from the first draft", () => {
    const legacy = normalizeRecallCardData({
      query: "pnpm",
      confirmedCount: 1,
      confirmedTotal: 2,
      pendingCount: 0,
      pendingTotal: 0,
      truncated: true,
      lines: ["- [global] Use pnpm: prefer pnpm — body snippet"],
      text: "<dual-mem-recall>...</dual-mem-recall>",
    });
    expect(legacy).toMatchObject({
      query: "pnpm",
      confirmedTotal: 2,
      pendingTotal: 0,
      truncated: true,
      confirmed: [
        {
          library: "global",
          name: "Use pnpm",
          description: "prefer pnpm",
          snippet: "body snippet",
        },
      ],
    });
    const plain = render(legacy as RecallCardData, 80, false);
    expect(plain).toContain("Use pnpm");
    expect(plain).toContain("1 of 2 recalled");
  });

  it("stays within narrow widths", () => {
    for (const width of [40, 24, 10, 1]) {
      for (const expanded of [false, true]) {
        const lines = render(sample, width, expanded).split("\n");
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });
});
