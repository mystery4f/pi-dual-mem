/**
 * Unit tests for the read-only dream transcript panel: project selection,
 * async detail loading, Pi-style transcript toggles, scrolling/paging, back
 * navigation, empty/error states, Escape closing and width-safe rendering.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import type {
  DreamViewProjectData,
  DreamViewProjectLoad,
  DreamViewProjectSummary,
} from "../../src/dream-view.js";
import {
  DreamViewPanel,
  type DreamViewPanelKeybindings,
  type DreamViewPanelOptions,
} from "../../src/ui/dream-view-panel.js";

const fakeTheme = {
  fg: (_color: string, text: string) => text,
  bg: (_color: string, text: string) => text,
  bold: (text: string) => text,
  italic: (text: string) => text,
  underline: (text: string) => text,
  strikethrough: (text: string) => text,
} as unknown as Theme;

const keybindings: DreamViewPanelKeybindings = {
  matches(data, binding) {
    const bindings: Record<string, readonly string[]> = {
      "tui.select.up": ["up", "\x1b[A"],
      "tui.select.down": ["down", "\x1b[B"],
      "tui.select.confirm": ["enter", "\r", "\n"],
      "tui.select.cancel": ["escape", "\x1b", "\x03"],
      "tui.select.left": ["left", "\x1b[D"],
    };
    return (bindings[binding] ?? []).includes(data);
  },
};

const projects: readonly DreamViewProjectSummary[] = [
  { name: "github.com__org__alpha", directory: "/data/dream-durable/github.com__org__alpha" },
  { name: "github.com__org__beta", directory: "/data/dream-durable/github.com__org__beta" },
];

const sampleData: DreamViewProjectData = {
  name: "github.com__org__alpha",
  directory: "/data/dream-durable/github.com__org__alpha",
  projectKeys: ["github.com/org/alpha"],
  conversations: [{ id: "1", entryCount: 2 }],
  documents: [{ id: "doc-1", kind: "pi-dual-mem.dream-runtime" }],
  checkpoints: [
    {
      projectKey: "github.com/org/alpha",
      rounds: 3,
      lastSuccessAt: "2026-12-17T00:00:00.000Z",
      lastScanned: 2,
      pendingArchive: 1,
      updatedAt: "2026-12-17T01:00:00.000Z",
    },
    { projectKey: "broken", error: "unreadable checkpoint JSON" },
  ],
  entries: [
    {
      id: "1",
      kind: "pi.user",
      date: "2026-12-19 10:30",
      text: "Summarize my memory",
      messages: [{ role: "user", blocks: [{ type: "text", text: "Summarize my memory" }] }],
    },
    {
      id: "2",
      kind: "pi.assistant",
      date: "2026-12-19 10:31",
      text: "[thinking]\nweigh the evidence\n\nFinal answer",
      messages: [
        {
          role: "assistant",
          blocks: [
            { type: "thinking", thinking: "weigh the evidence" },
            { type: "text", text: "Final answer" },
          ],
        },
      ],
    },
  ],
};

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makePanel(overrides: Partial<DreamViewPanelOptions> = {}) {
  const done = vi.fn();
  const requestRender = vi.fn();
  const loadProject = vi.fn(
    async (_project: DreamViewProjectSummary): Promise<DreamViewProjectLoad> => ({
      ok: true,
      data: sampleData,
    }),
  );
  const panel = new DreamViewPanel({
    theme: fakeTheme,
    keybindings,
    projects,
    root: "/data/dream-durable",
    loadProject,
    requestRender,
    done,
    ...overrides,
  });
  return { panel, done, requestRender, loadProject };
}

function userEntry(id: number, text?: string): DreamViewProjectData["entries"][number] {
  const body = text ?? `Entry line ${id}`;
  return {
    id: String(id),
    kind: "pi.user",
    date: "2026-12-19 10:30",
    text: body,
    messages: [{ role: "user", blocks: [{ type: "text", text: body }] }],
  };
}

describe("DreamViewPanel", () => {
  it("renders the project list within the width and moves the cursor", () => {
    const { panel } = makePanel();
    const lines = panel.render(80);
    const text = lines.join("\n");
    expect(text).toContain("Dream transcripts (2)");
    expect(text).toContain("/data/dream-durable");
    expect(text).toContain("github.com__org__alpha");
    expect(text).toContain("github.com__org__beta");
    expect(text).toContain("Cursor: ↑↓ move · Enter open · Esc close");
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(80);

    panel.handleInput("\x1b[B");
    expect(panel.cursor).toBe(1);
    panel.handleInput("k");
    expect(panel.cursor).toBe(0);
    panel.handleInput("up");
    expect(panel.cursor).toBe(1);
  });

  it("loads the selected project on Enter and renders entries, checkpoints and pi transcript blocks", async () => {
    const { panel, loadProject } = makePanel({ visibleRows: 100 });
    panel.handleInput("\r");
    expect(loadProject).toHaveBeenCalledWith(projects[0]);
    expect(panel.currentMode).toBe("detail");
    expect(panel.render(80).join("\n")).toContain("Loading transcript…");
    await flush();
    const rows = panel.render(80);
    const text = rows.join("\n");
    expect(rows.some((row) => /^│ ─+ │$/.test(row))).toBe(true);
    expect(text).toContain("Dream transcript — github.com__org__alpha");
    expect(text).toContain("Project: github.com/org/alpha");
    expect(text).toContain("Checkpoints (2)");
    expect(text).toContain("rounds 3");
    expect(text).toContain("last success 2026-12-17 00:00");
    expect(text).toContain("- broken: unreadable checkpoint JSON");
    expect(text).toContain("Entries (2)");
    expect(text).toContain("Summarize my memory");
    expect(text).toContain("Final answer");
    // Thinking is collapsed by default and revealed with t.
    expect(text).not.toContain("weigh the evidence");
    expect(text).toContain("Thinking...");
    expect(text).toContain("↑↓ scroll");
    expect(text).toMatch(/\(\d+\/\d+ · \d+%\)/);
    expect(text).toContain("Esc close");

    panel.handleInput("t");
    const thinking = panel.render(120).join("\n");
    expect(thinking).toContain("weigh the evidence");
    expect(thinking).toContain("thinking:on");
    expect(panel.render(140).join("\n")).toContain("←/b projects");

    panel.handleInput("i");
    const info = panel.render(120).join("\n");
    expect(info).toContain("#1 pi.user · 2026-12-19 10:30");
    expect(info).toContain("#2 pi.assistant · 2026-12-19 10:31");
    expect(info).toContain("info:on");
  });

  it("keeps the footer navigation hint alone when the readout cannot fit", async () => {
    const { panel } = makePanel();
    panel.handleInput("\r");
    await flush();
    const text = panel.render(60).join("\n");
    expect(text).toContain("↑↓ scroll");
    expect(text).toContain("Esc close");
    expect(text).not.toMatch(/\(\d+\/\d+ · \d+%\)/);
  });

  it("scrolls and pages through the transcript without passing the bounds", async () => {
    const longEntries: DreamViewProjectData = {
      ...sampleData,
      entries: Array.from({ length: 12 }, (_, index) => userEntry(index + 1)),
    };
    const { panel } = makePanel({
      visibleRows: 4,
      loadProject: async () => ({ ok: true, data: longEntries }),
    });
    panel.handleInput("\r");
    await flush();

    const top = panel.render(80).join("\n");
    expect(panel.transcriptPosition).toMatchObject({ unit: 0, message: 0, messageCount: 12 });
    expect(top).toContain("Project:");

    panel.handleInput("j");
    expect(panel.transcriptPosition?.unit).toBe(0);

    panel.handleInput("d");
    const paged = panel.render(80).join("\n");
    expect(paged).not.toBe(top);

    for (let step = 0; step < 60; step += 1) panel.handleInput("d");
    const bottom = panel.render(80).join("\n");
    expect(bottom).toContain("Entry line 12");
    expect(panel.transcriptPosition).toMatchObject({ messageCount: 12 });
    const bottomPosition = panel.transcriptPosition;
    panel.handleInput("d");
    expect(panel.render(80).join("\n")).toBe(bottom);
    expect(panel.transcriptPosition).toEqual(bottomPosition);

    for (let step = 0; step < 60; step += 1) panel.handleInput("u");
    const backAtTop = panel.render(80).join("\n");
    expect(panel.transcriptPosition).toMatchObject({ unit: 0, message: 0 });
    expect(backAtTop).toContain("Project:");
    expect(backAtTop).toBe(top);

    panel.handleInput("G");
    expect(panel.render(80).join("\n")).toBe(bottom);
    panel.handleInput("g");
    expect(panel.render(80).join("\n")).toBe(top);
  });

  it("jumps between prompts with n and p and stops at the ends", async () => {
    const promptEntries: DreamViewProjectData = {
      ...sampleData,
      entries: [userEntry(1), userEntry(2), userEntry(3)],
    };
    const { panel, requestRender } = makePanel({
      visibleRows: 1,
      loadProject: async () => ({ ok: true, data: promptEntries }),
    });
    panel.handleInput("\r");
    await flush();
    panel.render(80);
    expect(panel.transcriptPosition).toMatchObject({ unit: 0, message: 0, messageCount: 3 });

    requestRender.mockClear();
    panel.handleInput("p");
    expect(panel.transcriptPosition?.unit).toBe(0);
    expect(requestRender).not.toHaveBeenCalled();

    panel.handleInput("n");
    expect(panel.transcriptPosition).toMatchObject({ unit: 1, message: 1 });
    expect(requestRender).toHaveBeenCalledTimes(1);
    panel.render(80);
    panel.handleInput("n");
    expect(panel.transcriptPosition).toMatchObject({ unit: 2, message: 2 });
    panel.render(80);
    panel.handleInput("n");
    expect(panel.transcriptPosition).toMatchObject({ unit: 3, message: 3 });
    const atLast = panel.render(80).join("\n");

    requestRender.mockClear();
    panel.handleInput("n");
    expect(panel.render(80).join("\n")).toBe(atLast);
    expect(panel.transcriptPosition).toMatchObject({ unit: 3, message: 3 });
    expect(requestRender).not.toHaveBeenCalled();

    panel.handleInput("p");
    expect(panel.transcriptPosition).toMatchObject({ unit: 2, message: 2 });
    panel.render(80);
    panel.handleInput("p");
    expect(panel.transcriptPosition).toMatchObject({ unit: 1, message: 1 });
    panel.render(80);
    requestRender.mockClear();
    panel.handleInput("p");
    expect(panel.transcriptPosition).toMatchObject({ unit: 1, message: 1 });
    expect(requestRender).not.toHaveBeenCalled();
  });

  it("shows the prompt jump keys in the footer and the narrow fallback", async () => {
    const { panel } = makePanel();
    panel.handleInput("\r");
    await flush();
    const wide = panel.render(140).join("\n");
    expect(wide).toContain("n/p prompt");
    expect(wide).toContain("←/b projects");
    const oneRow = panel.render(80).join("\n");
    expect(oneRow).toContain("n/p prompt");
    const narrow = panel.render(50).join("\n");
    expect(narrow).toContain("n/p prompt");
    expect(narrow).toContain("↑↓ n/p prompt");
    expect(narrow).toContain("g/G");
    expect(narrow).not.toMatch(/\(\d+\/\d+ · \d+%\)/);
  });

  it("keeps the cursor while live updates append entries and can reach the new end", async () => {
    const first: DreamViewProjectData = {
      ...sampleData,
      entries: Array.from({ length: 10 }, (_, index) => userEntry(index + 1)),
    };
    const { panel, requestRender } = makePanel({
      visibleRows: 4,
      loadProject: async () => ({ ok: true, data: first }),
    });
    panel.handleInput("\r");
    await flush();
    panel.render(80);
    for (let step = 0; step < 40; step += 1) panel.handleInput("d");
    panel.render(80);
    const before = panel.transcriptPosition;
    expect(before?.messageCount).toBe(10);
    const beforeUnit = before?.unit ?? -1;

    requestRender.mockClear();
    panel.updateDetail(projects[0] as DreamViewProjectSummary, {
      ok: true,
      data: { ...first, entries: [...first.entries, userEntry(11)] },
    });
    expect(requestRender).toHaveBeenCalled();
    const afterUpdate = panel.render(80).join("\n");
    expect(panel.transcriptPosition).toMatchObject({
      unit: before?.unit,
      message: before?.message,
    });
    expect(afterUpdate).toContain("Entry line 10");
    expect(afterUpdate).not.toContain("Entry line 11");

    panel.handleInput("G");
    const end = panel.render(80).join("\n");
    expect(end).toContain("Entry line 11");
    expect(panel.transcriptPosition?.unit ?? -1).toBeGreaterThan(beforeUnit);
    expect(panel.transcriptPosition?.messageCount).toBe(11);
  });

  it("returns to the project list on b or left and closes on Esc", async () => {
    const { panel, done } = makePanel();
    panel.handleInput("\r");
    await flush();
    panel.handleInput("b");
    expect(panel.currentMode).toBe("projects");
    expect(done).not.toHaveBeenCalled();
    panel.handleInput("\r");
    await flush();
    panel.handleInput("\x1b[D");
    expect(panel.currentMode).toBe("projects");
    panel.handleInput("\x1b");
    expect(panel.isFinished).toBe(true);
    expect(done).toHaveBeenCalledTimes(1);
    panel.handleInput("\x1b");
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("closes on Esc in the project list and accepts q", () => {
    const { panel, done } = makePanel();
    panel.handleInput("q");
    expect(panel.isFinished).toBe(true);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("shows friendly empty and error states", async () => {
    const empty = makePanel({ projects: [] });
    const emptyText = empty.panel.render(80).join("\n");
    expect(emptyText).toContain("Dream transcripts (0)");
    expect(emptyText).toContain("No durable dream transcripts found.");
    expect(emptyText).toContain("Looked in /data/dream-durable");
    expect(emptyText).toContain("Run /dual-mem dream-nightly to create one.");
    empty.panel.handleInput("\x1b");
    expect(empty.done).toHaveBeenCalledTimes(1);

    const listedError = makePanel({
      projects: [],
      error: "Could not read durable dream transcripts",
    });
    expect(listedError.panel.render(80).join("\n")).toContain(
      "Could not read durable dream transcripts",
    );

    const loadError = makePanel({
      loadProject: async () => ({ ok: false, message: "missing @earendil-works/pi-durable" }),
    });
    loadError.panel.handleInput("\r");
    await flush();
    const text = loadError.panel.render(80).join("\n");
    expect(text).toContain("missing @earendil-works/pi-durable");
    expect(text).toContain("←/b projects · Esc close");
    loadError.panel.handleInput("b");
    expect(loadError.panel.currentMode).toBe("projects");
  });

  it("turns a rejected load promise into a friendly error state", async () => {
    const { panel } = makePanel({
      loadProject: async () => {
        throw new Error("boom");
      },
    });
    panel.handleInput("\r");
    await flush();
    const text = panel.render(80).join("\n");
    expect(text).toContain("Could not read durable dream transcript: boom");
    expect(text).toContain("←/b projects · Esc close");
  });

  it("keeps long lines and narrow widths width-safe", async () => {
    const body = `${"long text ".repeat(40)}\nsecond line`;
    const longData: DreamViewProjectData = {
      ...sampleData,
      entries: [
        {
          id: "1",
          kind: "pi.assistant",
          date: "2026-12-19 10:30",
          text: body,
          messages: [
            {
              role: "assistant",
              blocks: [
                { type: "thinking", thinking: "secret ".repeat(30) },
                { type: "text", text: body },
              ],
            },
          ],
        },
      ],
    };
    const { panel } = makePanel({
      visibleRows: 100,
      loadProject: async () => ({ ok: true, data: longData }),
    });
    panel.handleInput("\r");
    await flush();
    for (const width of [24, 40, 80]) {
      for (const line of panel.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
    panel.handleInput("t");
    panel.handleInput("o");
    for (const width of [24, 40, 80]) {
      for (const line of panel.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it("shows live dream progress and refreshes detail without leaving the view", async () => {
    const progressData: DreamViewProjectData = {
      ...sampleData,
      progress: {
        outcome: "running",
        stage: "asking-model",
        model: "fake/m",
        scanned: 2,
        total: 5,
        queued: 2,
        updatedAt: "2026-12-19T10:31:00.000Z",
      },
    };
    const { panel, requestRender } = makePanel({
      visibleRows: 100,
      loadProject: async () => ({ ok: true, data: progressData }),
    });
    panel.handleInput("\r");
    await flush();
    const text = panel.render(80).join("\n");
    expect(text).toContain("dream running");
    expect(text).toContain("asking model");
    expect(text).toContain("records 2/5");
    expect(text).not.toContain("pending 1");

    requestRender.mockClear();
    panel.updateDetail(projects[0] as DreamViewProjectSummary, {
      ok: false,
      message: "partial scan failed",
      partial: { ...progressData, progress: { outcome: "failed", error: "boom" } },
    });
    expect(panel.currentMode).toBe("detail");
    expect(requestRender).toHaveBeenCalled();
    const refreshed = panel.render(80).join("\n");
    expect(refreshed).toContain("partial scan failed");
    expect(refreshed).toContain("error boom");
  });

  it("marks a running dream in the progress header even before progress is recorded", async () => {
    const { panel } = makePanel({ isDreamRunning: () => true });
    panel.handleInput("\r");
    await flush();
    expect(panel.render(80).join("\n")).toContain("dream running");
  });
  it("shows relative age for a finished dream progress header", async () => {
    const { panel } = makePanel({
      now: () => new Date("2026-12-19T10:33:00.000Z"),
      loadProject: async () => ({
        ok: true,
        data: {
          ...sampleData,
          progress: {
            outcome: "completed",
            model: "fake/m",
            finishedAt: "2026-12-19T10:30:00.000Z",
            updatedAt: "2026-12-19T10:30:00.000Z",
          },
        },
      }),
    });
    panel.handleInput("\r");
    await flush();
    const text = panel.render(80).join("\n");
    expect(text).toContain("dream completed · 3m ago");
    expect(text).toContain("updated 2026-12-19 10:30");
  });
});
