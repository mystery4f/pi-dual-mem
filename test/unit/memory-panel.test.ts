/**
 * Unit tests for the `/dual-mem memory` panel: cross-library list rendering,
 * cursor wrap and paging, the detail view, explicit delete confirmation,
 * refresh and cursor recovery after deletion, busy state, mouse input,
 * error/empty states, terminal-row clamping and width safety.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import type { EntryRecord } from "../../src/entry-file.js";
import {
  MemoryPanel,
  type MemoryPanelDeleteResult,
  type MemoryPanelKeybindings,
  type MemoryPanelLibrary,
  type MemoryPanelOptions,
} from "../../src/ui/memory-panel.js";

const fakeTheme = {
  fg: (_color: string, text: string) => text,
  bg: (_color: string, text: string) => text,
  bold: (text: string) => text,
  italic: (text: string) => text,
  underline: (text: string) => text,
  strikethrough: (text: string) => text,
} as unknown as Theme;

const keybindings: MemoryPanelKeybindings = {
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

function entry(
  name: string,
  overrides: Partial<EntryRecord> & { description?: string } = {},
): EntryRecord {
  return {
    name,
    description: `About ${name}`,
    type: "preference",
    createdAt: "2026-01-02T03:04:05.000Z",
    modifiedAt: "2026-02-03T04:05:06.000Z",
    body: `Body of ${name}.`,
    ...overrides,
  };
}

function globalLibrary(entries: readonly EntryRecord[]): MemoryPanelLibrary {
  return {
    location: "global",
    label: "Global memory",
    entries,
    indexUsage: 120,
    indexLimit: 12000,
    provenance: Object.fromEntries(entries.map((item) => [item.name, "manual" as const])),
  };
}

function pluginLibrary(entries: readonly EntryRecord[]): MemoryPanelLibrary {
  return {
    location: "pi-plugin",
    label: "Domain pi-plugin — Plugin work",
    entries,
  };
}

function sampleLibraries(): MemoryPanelLibrary[] {
  return [
    globalLibrary([entry("apple"), entry("banana"), entry("cherry")]),
    pluginLibrary([entry("plugin-tip", { type: "gotcha", body: "Plugin body." })]),
  ];
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makePanel(overrides: Partial<MemoryPanelOptions> = {}) {
  let libraries = sampleLibraries();
  const done = vi.fn();
  const requestRender = vi.fn();
  const deleteEntry = vi.fn(
    async (library: MemoryPanelLibrary["location"], removed: EntryRecord) => {
      const current = libraries.find((item) => item.location === library);
      if (current !== undefined) {
        libraries = libraries.map((item) =>
          item.location === library
            ? {
                ...item,
                entries: item.entries.filter((candidate) => candidate.name !== removed.name),
              }
            : item,
        );
      }
      return { ok: true, message: `Deleted from global memory: ${removed.name}.` };
    },
  ) satisfies MemoryPanelOptions["deleteEntry"];
  const refresh = vi.fn(async () => {});
  const panel = new MemoryPanel({
    theme: fakeTheme,
    keybindings,
    getLibraries: () => libraries,
    deleteEntry,
    refresh,
    requestRender,
    done,
    ...overrides,
  });
  return {
    panel,
    done,
    requestRender,
    deleteEntry,
    refresh,
    setLibraries: (next: MemoryPanelLibrary[]) => {
      libraries = next;
    },
    libraries: () => libraries,
  };
}

function text(panel: MemoryPanel, width = 100): string {
  return panel.render(width).join("\n");
}

function mouseEvent(partial: Partial<TuiMouseEvent>): TuiMouseEvent {
  return { type: "click", button: "left", x: 4, y: 1, ...partial } as TuiMouseEvent;
}

describe("MemoryPanel list", () => {
  it("lists entries from every library in order with library badges", () => {
    const { panel } = makePanel();
    const lines = panel.render(100);
    expect(lines[0]).toContain("Memory · 4 entries");
    expect(text(panel)).toContain("[global] preference · apple — About apple");
    expect(text(panel)).toContain("[global] preference · banana — About banana");
    expect(text(panel)).toContain("[pi-plugin] gotcha · plugin-tip — About plugin-tip");
    expect(panel.selectedName).toBe("apple");
    expect(panel.mode).toBe("list");
  });

  it("lists every library with entry counts, including empty and unavailable libraries", () => {
    const libraries: MemoryPanelLibrary[] = [
      { location: "global", label: "Global memory", entries: [] },
      { location: "typescript", label: "Domain typescript", entries: [], error: "ENOENT" },
      pluginLibrary([entry("plugin-tip")]),
    ];
    const { panel } = makePanel({ getLibraries: () => libraries });
    const rendered = text(panel);
    expect(rendered).toContain("Global memory (0 entries)");
    expect(rendered).toContain("Domain typescript (0 entries · unavailable)");
    expect(rendered).toContain("Domain pi-plugin — Plugin work (1 entry)");
  });

  it("wraps the cursor across libraries and pages with PgUp/PgDn", () => {
    const { panel } = makePanel();
    panel.handleInput("\x1b[B");
    expect(panel.selectedName).toBe("banana");
    panel.handleInput("k");
    expect(panel.selectedName).toBe("apple");
    panel.handleInput("\x1b[A");
    expect(panel.selectedName).toBe("plugin-tip");
    panel.handleInput("\x1b[B");
    expect(panel.selectedName).toBe("apple");
    panel.handleInput("\x1b[6~");
    expect(panel.selectedName).toBe("cherry");
    panel.handleInput("u");
    expect(panel.selectedName).toBe("apple");
  });

  it("shows empty state and closes on Esc, q or Enter", () => {
    for (const key of ["\x1b", "q", "\r"]) {
      const { panel, done } = makePanel({ getLibraries: () => [] });
      const rendered = text(panel);
      expect(rendered).toContain("No memories.");
      expect(rendered).toContain("Memory · 0 entries");
      expect(rendered).toContain("Esc close");
      panel.handleInput(key);
      expect(panel.isFinished).toBe(true);
      expect(done).toHaveBeenCalledTimes(1);
    }
  });

  it("renders an unavailable library error and still lists healthy entries", () => {
    const libraries: MemoryPanelLibrary[] = [
      {
        location: "global",
        label: "Global memory",
        entries: [],
        error: "EACCES: permission denied",
      },
      pluginLibrary([entry("plugin-tip")]),
    ];
    const { panel } = makePanel({ getLibraries: () => libraries });
    const rendered = text(panel);
    expect(rendered).toContain("Global memory unavailable: EACCES: permission denied");
    expect(rendered).toContain("[pi-plugin] preference · plugin-tip");
    expect(rendered).toContain("Memory · 1 entry");
  });

  it("shows status line for invalid skipped files and description fallback", () => {
    const libraries: MemoryPanelLibrary[] = [
      { ...globalLibrary([entry("no-desc", { description: undefined })]), invalid: 2 },
    ];
    const { panel } = makePanel({ getLibraries: () => libraries });
    const rendered = text(panel);
    expect(rendered).toContain("no-desc — Body of no-desc.");
    expect(rendered).toContain("Global memory (1 entry · 2 invalid)");
  });

  it("closes with q and Esc from the list", () => {
    for (const key of ["q", "\x1b", "\x03"]) {
      const { panel, done } = makePanel();
      panel.handleInput(key);
      expect(panel.isFinished).toBe(true);
      expect(done).toHaveBeenCalledTimes(1);
      panel.handleInput("q");
      expect(done).toHaveBeenCalledTimes(1);
    }
  });

  it("clamps to terminal rows and shows window indicators", () => {
    const many = Array.from({ length: 30 }, (_, index) => entry(`item-${String(index)}`));
    const { panel } = makePanel({
      getLibraries: () => [globalLibrary(many)],
      visibleRows: 10,
      getTerminalRows: () => 12,
    });
    for (let index = 0; index < 12; index += 1) panel.handleInput("\x1b[B");
    const lines = panel.render(80);
    expect(lines.length).toBeLessThanOrEqual(12);
    const joined = lines.join("\n");
    expect(joined).toContain("↑");
    expect(joined).toContain("↓");
    expect(joined).toContain("item-12");
  });

  it("keeps every line within width on narrow and wide terminals", () => {
    const longEntry = entry("long-name-{tricky}", {
      description: "描述 with \x1b[31mred\x1b[0m and a very long tail ".repeat(4),
      type: "gotcha",
      body: "中文正文 with\t tabs and combined accents e\u0301 \x1b[1mbold\x1b[0m\n".repeat(8),
    });
    const libraries: MemoryPanelLibrary[] = [
      {
        location: "pi-plugin",
        label: "Domain pi-plugin — Plugin work with a very long description ".repeat(2),
        entries: [longEntry],
        error: "不可读：".repeat(8),
      },
      globalLibrary([entry("a"), entry("b")]),
    ];
    for (const width of [20, 30, 40, 60, 80, 120]) {
      const { panel } = makePanel({ getLibraries: () => libraries });
      panel.handleInput("\r");
      for (const line of panel.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
      panel.handleInput("\x1b");
      for (const line of panel.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });
});

describe("MemoryPanel detail", () => {
  it("opens a detail view with metadata, provenance and full body", () => {
    const { panel } = makePanel();
    panel.handleInput("\r");
    expect(panel.mode).toBe("detail");
    expect(panel.detailKey).toBe("global\u0000apple");
    const rendered = text(panel);
    expect(rendered).toContain("Memory · apple");
    expect(rendered).toContain("Library");
    expect(rendered).toContain("Global memory");
    expect(rendered).toContain("Category");
    expect(rendered).toContain("preference");
    expect(rendered).toContain("Name");
    expect(rendered).toContain("Description");
    expect(rendered).toContain("About apple");
    expect(rendered).toContain("2026-01-02");
    expect(rendered).toContain("UTC");
    expect(rendered).toContain("Provenance");
    expect(rendered).toContain("manual");
    expect(rendered).toContain("── Body");
    expect(rendered).toContain("Body of apple.");
  });

  it("returns to the list with Esc, b or h and keeps the cursor on the same entry", () => {
    for (const back of ["\x1b", "b", "h"]) {
      const { panel } = makePanel();
      panel.handleInput("\r");
      expect(panel.mode).toBe("detail");
      panel.handleInput(back);
      expect(panel.mode).toBe("list");
      expect(panel.detailKey).toBeUndefined();
      expect(panel.selectedName).toBe("apple");
    }
  });

  it("closes on q from the detail view", () => {
    const { panel, done } = makePanel();
    panel.handleInput("\r");
    panel.handleInput("q");
    expect(panel.isFinished).toBe(true);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("scrolls long bodies with j/k, paging and g/G", () => {
    const body = Array.from({ length: 60 }, (_, index) => `body-line-${String(index)}`).join("\n");
    const libraries = [globalLibrary([entry("long", { body })])];
    const { panel } = makePanel({ getLibraries: () => libraries, detailRows: 20 });
    panel.handleInput("\r");
    expect(text(panel)).toContain("body-line-0");
    panel.handleInput("j");
    panel.handleInput("\x1b[6~");
    const paged = text(panel);
    expect(paged).toContain("↑");
    expect(paged).not.toContain("body-line-0");
    panel.handleInput("G");
    expect(text(panel)).toContain("body-line-59");
    panel.handleInput("g");
    expect(text(panel)).toContain("body-line-0");
    expect(text(panel)).not.toContain("body-line-59");
  });

  it("clamps detail render to terminal rows with window position", () => {
    const body = Array.from({ length: 80 }, (_, index) => `line-${String(index)}`).join("\n");
    const { panel } = makePanel({
      getLibraries: () => [globalLibrary([entry("long", { body })])],
      getTerminalRows: () => 12,
    });
    panel.handleInput("\r");
    const lines = panel.render(80);
    expect(lines.length).toBeLessThanOrEqual(12);
    expect(lines[0]).toContain("Memory · long");
    expect(lines.join("\n")).toContain("/");
  });

  it("handles a detail row disappearing after refresh", async () => {
    const { panel, setLibraries } = makePanel();
    panel.handleInput("\r");
    setLibraries([pluginLibrary([entry("plugin-tip")])]);
    await panel.refresh();
    expect(panel.mode).toBe("list");
    expect(panel.selectedName).toBe("plugin-tip");
  });
});

describe("MemoryPanel delete", () => {
  it("requires explicit y confirmation and cancels on any other key", async () => {
    const { panel, deleteEntry } = makePanel();
    panel.handleInput("d");
    expect(panel.deleteConfirmation).toBeDefined();
    const confirming = text(panel);
    expect(confirming).toContain('Delete "apple" from Global memory? Press y to confirm');
    expect(confirming).toContain("y confirm · any other key cancels");
    panel.handleInput("n");
    expect(panel.deleteConfirmation).toBeUndefined();
    expect(deleteEntry).not.toHaveBeenCalled();
    expect(panel.resultMessage).toBeUndefined();
    panel.handleInput("d");
    panel.handleInput("\x1b[B");
    expect(panel.deleteConfirmation).toBeUndefined();
    expect(panel.selectedName).toBe("apple");
    panel.handleInput("x");
    expect(panel.deleteConfirmation).toBeUndefined();
    expect(deleteEntry).not.toHaveBeenCalled();
  });

  it("deletes the focused entry, refreshes and moves the cursor to the next entry", async () => {
    const { panel, deleteEntry, refresh } = makePanel();
    panel.handleInput("\x1b[B");
    expect(panel.selectedName).toBe("banana");
    panel.handleInput("d");
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.resultMessage).toBeDefined());
    expect(deleteEntry).toHaveBeenCalledTimes(1);
    const [library, removed] = deleteEntry.mock.calls[0] ?? [];
    expect(library).toBe("global");
    expect((removed as EntryRecord).name).toBe("banana");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(panel.resultMessage).toContain("Deleted from global memory: banana.");
    expect(panel.resultOk).toBe(true);
    expect(panel.selectedName).toBe("cherry");
    const rendered = text(panel);
    expect(rendered).not.toContain("banana — About banana");
    expect(rendered).toContain("cherry — About cherry");
    expect(rendered).toContain("Result: Deleted from global memory: banana.");
    expect(rendered).toContain("Memory · 3 entries");
  });

  it("shows empty state after deleting the last entry and stays open", async () => {
    const { panel, done, setLibraries } = makePanel();
    setLibraries([globalLibrary([entry("only")])]);
    await panel.refresh();
    panel.handleInput("d");
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.resultMessage).toBeDefined());
    expect(panel.selectedName).toBeUndefined();
    const rendered = text(panel);
    expect(rendered).toContain("No memories.");
    expect(rendered).toContain("Result: Deleted from global memory: only.");
    expect(done).not.toHaveBeenCalled();
    panel.handleInput("q");
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("deletes from the detail view and returns to the list", async () => {
    const { panel, deleteEntry } = makePanel();
    panel.handleInput("\x1b[B");
    panel.handleInput("\r");
    expect(panel.mode).toBe("detail");
    panel.handleInput("d");
    expect(text(panel)).toContain('Delete "banana" from Global memory?');
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.resultMessage).toBeDefined());
    expect(deleteEntry).toHaveBeenCalledTimes(1);
    expect(panel.mode).toBe("list");
    expect(panel.detailKey).toBeUndefined();
    expect(panel.selectedName).toBe("cherry");
  });

  it("reports a failed delete and keeps the entry", async () => {
    const { panel } = makePanel({
      deleteEntry: async (): Promise<MemoryPanelDeleteResult> => ({
        ok: false,
        message: "Could not delete apple: EACCES",
      }),
    });
    panel.handleInput("d");
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.resultMessage).toBeDefined());
    expect(panel.resultOk).toBe(false);
    expect(panel.resultMessage).toContain("Could not delete apple: EACCES");
    expect(panel.selectedName).toBe("apple");
    expect(text(panel)).toContain("Result: Could not delete apple: EACCES");
    expect(text(panel)).toContain("apple — About apple");
  });

  it("turns a thrown delete error into a failed result", async () => {
    const { panel } = makePanel({
      deleteEntry: async (): Promise<MemoryPanelDeleteResult> => {
        throw new Error("disk full");
      },
    });
    panel.handleInput("d");
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.resultMessage).toBeDefined());
    expect(panel.resultOk).toBe(false);
    expect(panel.resultMessage).toContain("disk full");
  });

  it("shows Working… while busy and ignores input until the delete settles", async () => {
    let release: (value: MemoryPanelDeleteResult) => void = () => {};
    const pending = new Promise<MemoryPanelDeleteResult>((resolve) => {
      release = resolve;
    });
    const { panel, done } = makePanel({ deleteEntry: () => pending });
    panel.handleInput("d");
    panel.handleInput("y");
    await flush();
    const busy = text(panel);
    expect(busy).toContain("Working…");
    panel.handleInput("q");
    panel.handleInput("d");
    expect(panel.isFinished).toBe(false);
    expect(done).not.toHaveBeenCalled();
    release({ ok: false, message: "Delete was refused." });
    await vi.waitFor(() => expect(panel.resultMessage).toBeDefined());
    expect(panel.selectedName).toBe("apple");
    panel.handleInput("q");
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("shows a refresh error after a successful delete and still updates the list", async () => {
    const { panel } = makePanel({
      refresh: async () => {
        throw new Error("ENOENT");
      },
    });
    panel.handleInput("d");
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.resultMessage).toBeDefined());
    const rendered = text(panel);
    expect(rendered).toContain("Could not refresh memories: ENOENT");
    expect(rendered).not.toContain("apple — About apple");
  });

  it("does not start a delete when the confirming row disappeared", async () => {
    const { panel, deleteEntry, setLibraries } = makePanel();
    panel.handleInput("d");
    setLibraries([pluginLibrary([entry("plugin-tip")])]);
    await panel.refresh();
    expect(panel.deleteConfirmation).toBeUndefined();
    panel.handleInput("y");
    panel.handleInput("y");
    await flush();
    expect(deleteEntry).not.toHaveBeenCalled();
    expect(panel.deleteConfirmation).toBeUndefined();
  });
});

describe("MemoryPanel mouse and refresh", () => {
  it("selects a row on click and opens detail on double click", () => {
    const { panel } = makePanel();
    const lines = panel.render(100);
    const secondRowLine = lines.findIndex((line) => line.includes("banana — About banana"));
    expect(secondRowLine).toBeGreaterThan(0);
    const click = panel.handleMouse(mouseEvent({ y: secondRowLine }));
    expect(click).toEqual({ handled: true, render: true });
    expect(panel.selectedName).toBe("banana");
    panel.handleMouse(mouseEvent({ y: secondRowLine, clickCount: 2 }));
    expect(panel.mode).toBe("detail");
    expect(panel.detailKey).toBe("global\u0000banana");
  });

  it("opens detail when clicking the already selected entry once", () => {
    const { panel } = makePanel();
    const lines = panel.render(100);
    const firstRowLine = lines.findIndex((line) => line.includes("apple — About apple"));
    expect(firstRowLine).toBeGreaterThan(0);
    panel.handleMouse(mouseEvent({ y: firstRowLine }));
    expect(panel.mode).toBe("detail");
    expect(panel.detailKey).toBe("global\u0000apple");
  });

  it("ignores clicks outside rows and non-left buttons", () => {
    const { panel } = makePanel();
    panel.render(100);
    expect(panel.handleMouse(mouseEvent({ y: 999 }))).toBeUndefined();
    expect(panel.handleMouse(mouseEvent({ button: "right", y: 1 }))).toBeUndefined();
    expect(panel.selectedName).toBe("apple");
  });

  it("scrolls the list and detail with the wheel", () => {
    const { panel } = makePanel();
    panel.render(100);
    expect(panel.handleMouse(mouseEvent({ type: "wheel", wheelDelta: 1 }))).toEqual({
      handled: true,
      render: true,
    });
    expect(panel.selectedName).toBe("banana");
    panel.handleInput("\r");
    const handled = panel.handleMouse(mouseEvent({ type: "wheel", wheelDelta: 1 }));
    expect(handled).toEqual({ handled: true, render: true });
  });

  it("picks up new libraries on refresh and keeps the cursor on the same entry", async () => {
    const { panel, setLibraries, requestRender } = makePanel();
    panel.handleInput("\x1b[B");
    setLibraries([globalLibrary([entry("new-first"), entry("banana")])]);
    await panel.refresh();
    expect(panel.selectedName).toBe("banana");
    expect(requestRender).toHaveBeenCalled();
  });

  it("async keyboard input after finish is ignored", () => {
    const { panel, requestRender } = makePanel();
    panel.handleInput("q");
    const calls = requestRender.mock.calls.length;
    panel.handleInput("\x1b[B");
    panel.handleInput("d");
    expect(requestRender.mock.calls.length).toBe(calls);
    expect(panel.isFinished).toBe(true);
  });

  it("reloads libraries with r from the list and the detail view", async () => {
    const { panel, refresh, setLibraries } = makePanel();
    expect(text(panel)).toContain("r reload");
    setLibraries([globalLibrary([entry("fresh")])]);
    panel.handleInput("r");
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    await flush();
    expect(panel.selectedName).toBe("fresh");
    panel.handleInput("\r");
    expect(panel.mode).toBe("detail");
    setLibraries([globalLibrary([entry("fresh"), entry("second")])]);
    panel.handleInput("r");
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    await flush();
    expect(panel.mode).toBe("detail");
    expect(panel.selectedName).toBe("fresh");
  });
});
