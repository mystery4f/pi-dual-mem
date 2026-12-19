/**
 * Unit tests for the read-only dream transcript panel: project selection,
 * async detail loading, scrolling/paging, back navigation, empty/error states,
 * Escape closing and width-safe rendering.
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
  bold: (text: string) => text,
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
    },
    {
      id: "2",
      kind: "pi.assistant",
      date: "2026-12-19 10:31",
      text: "[thinking]\nweigh the evidence\n\nFinal answer",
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

  it("loads the selected project on Enter and renders entries and checkpoints", async () => {
    const { panel, loadProject } = makePanel({ visibleRows: 100 });
    panel.handleInput("\r");
    expect(loadProject).toHaveBeenCalledWith(projects[0]);
    expect(panel.currentMode).toBe("detail");
    expect(panel.render(80).join("\n")).toContain("Loading transcript…");
    await flush();
    const text = panel.render(80).join("\n");
    expect(text).toContain("Dream transcript — github.com__org__alpha");
    expect(text).toContain("Project: github.com/org/alpha");
    expect(text).toContain("Checkpoints (2)");
    expect(text).toContain("rounds 3");
    expect(text).toContain("last success 2026-12-17 00:00");
    expect(text).toContain("- broken: unreadable checkpoint JSON");
    expect(text).toContain("Entries (2)");
    expect(text).toContain("#1 pi.user · 2026-12-19 10:30");
    expect(text).toContain("Summarize my memory");
    expect(text).toContain("#2 pi.assistant · 2026-12-19 10:31");
    expect(text).toContain("Final answer");
    expect(text).toContain("Lines 1-");
    expect(text).toContain("↑↓ scroll");
    expect(text).toContain("←/b projects");
  });

  it("scrolls and pages through the detail view without passing the bounds", async () => {
    const longEntries: DreamViewProjectData = {
      ...sampleData,
      entries: Array.from({ length: 12 }, (_, index) => ({
        id: String(index + 1),
        kind: "pi.user",
        text: `Entry line ${index + 1}`,
      })),
    };
    const { panel } = makePanel({
      visibleRows: 4,
      loadProject: async () => ({ ok: true, data: longEntries }),
    });
    panel.handleInput("\r");
    await flush();

    expect(panel.scroll).toBe(0);
    expect(panel.render(80).join("\n")).toContain("Project:");

    panel.handleInput("j");
    expect(panel.scroll).toBe(1);
    panel.handleInput("\x1b[6~");
    expect(panel.scroll).toBe(5);
    panel.handleInput("d");
    expect(panel.scroll).toBe(9);
    for (let step = 0; step < 60; step += 1) panel.handleInput("d");
    const bottom = panel.scroll;
    expect(bottom).toBeGreaterThan(9);
    const later = panel.render(80).join("\n");
    expect(later).toContain("lines above");
    expect(later).toContain("Entry line 12");
    panel.handleInput("d");
    expect(panel.scroll).toBe(bottom);
    for (let step = 0; step < 60; step += 1) panel.handleInput("u");
    expect(panel.scroll).toBe(0);
    expect(panel.render(80).join("\n")).toContain("Lines 1-4 of");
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
    expect(emptyText).toContain("Run /dual-mem dream-run to create one.");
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
    const longData: DreamViewProjectData = {
      ...sampleData,
      entries: [
        {
          id: "1",
          kind: "pi.assistant",
          date: "2026-12-19 10:30",
          text: `${"long text ".repeat(40)}\nsecond line`,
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
        pending: 1,
        pendingShared: 1,
        pendingLocal: 0,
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
    expect(text).toContain("pending 1 (shared 1 · local 0)");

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
});
