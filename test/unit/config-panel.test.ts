/**
 * Config panel behavior: full config rendering, draft edits, nested pages,
 * explicit save, validation errors and cancel handling.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { defaultUserConfig, SCHEMA_URL } from "../../src/config.js";
import type { MemoryResult } from "../../src/store.js";
import {
  ConfigPanel,
  type ConfigPanelKeybindings,
  type ConfigPanelResult,
  type ConfigPanelSaveResult,
} from "../../src/ui/config-panel.js";

const fakeTheme = {
  fg: (_color: string, text: string) => text,
  bold: (text: string) => text,
  inverse: (text: string) => `[${text.trim()}]`,
} as unknown as Theme;

const keybindings: ConfigPanelKeybindings = {
  matches(data, binding) {
    const bindings: Record<string, readonly string[]> = {
      "tui.select.up": ["up", "\x1b[A"],
      "tui.select.down": ["down", "\x1b[B"],
      "tui.select.confirm": ["enter", "\r", "\n"],
      "tui.select.cancel": ["escape", "\x1b", "\x03"],
    };
    return (bindings[binding] ?? []).includes(data);
  },
};

const DOWN = "\x1b[B";
const ENTER = "\r";
const ESC = "\x1b";
const CTRL_U = "\x15";

const CONFIG_PATH = "/tmp/pi-agent/pi-dual-mem.json";

function loadedDocument(): Record<string, unknown> {
  return {
    $schema: SCHEMA_URL,
    ...defaultUserConfig("/tmp/pi-agent", "/tmp/home"),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function valueAt(document: Record<string, unknown>, path: string): unknown {
  let current: unknown = document;
  for (const part of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

interface Harness {
  panel: ConfigPanel;
  document: Record<string, unknown>;
  results: ConfigPanelResult[];
  saved: Record<string, unknown>[];
}

function makeHarness(
  options: {
    document?: Record<string, unknown>;
    visibleRows?: number;
    save?: (document: Record<string, unknown>) => Promise<MemoryResult<ConfigPanelSaveResult>>;
  } = {},
): Harness {
  const document = options.document ?? loadedDocument();
  const saved: Record<string, unknown>[] = [];
  const results: ConfigPanelResult[] = [];
  const panel = new ConfigPanel({
    theme: fakeTheme,
    keybindings,
    configPath: CONFIG_PATH,
    document,
    visibleRows: options.visibleRows ?? 12,
    save:
      options.save ??
      (async (draft) => {
        saved.push(structuredClone(draft));
        return {
          ok: true,
          value: { changed: true, backupPath: `${CONFIG_PATH}.bak` },
        };
      }),
    done: (result) => results.push(result),
  });
  return { panel, document, results, saved };
}

function render(panel: ConfigPanel, width = 140): string {
  return panel.render(width).join("\n");
}

function focus(panel: ConfigPanel, label: string): void {
  for (let step = 0; step < 60; step += 1) {
    if (render(panel).includes(`▎${label}`)) return;
    panel.handleInput(DOWN);
  }
  throw new Error(`Could not focus field: ${label}`);
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("ConfigPanel", () => {
  it("renders every user config field and group with width-safe lines", () => {
    const { panel } = makeHarness({ visibleRows: 80 });
    const screens: string[] = [];
    for (let tab = 0; tab < 9; tab += 1) {
      screens.push(render(panel, 100));
      panel.handleInput("\t");
    }
    const screen = screens.join("\n");
    expect(screen).toContain("Config");
    expect(screen).toContain("▍ Config");
    expect(screen).not.toMatch(/[╭╰╮╯│]/u);
    expect(screen).toContain(CONFIG_PATH);
    for (const label of [
      "Storage & limits",
      "Data directory",
      "Index character limit",
      "Injection character limit",
      "Entry body limit",
      "Description limit",
      "Domains",
      "Default domains",
      "Active domains",
      "Domain definitions",
      "Domain detectors",
      "Curate & capture",
      "Heuristic curation",
      "Max pending writes",
      "Pending expiry (days)",
      "Capture assistant text",
      "Capture thinking text",
      "Capture window (messages)",
      "Capture tool calls",
      "Capture tool call paths",
      "Capture tool call failures",
      "Dream",
      "Dream model",
      "Nightly dream",
      "Nightly dream time",
      "Session-end dream",
      "Candidate summary window",
      "Semantic",
      "Semantic search provider",
      "Recall",
      "Automatic recall",
      "Recall confirmed limit",
      "Recall pending limit",
      "Recall char budget",
      "Debug & project",
      "Debug logging",
      "Debug log path",
      "Project key",
      "Project aliases",
      "Write policy",
      "Global write policy",
      "Domain write policy",
      "Legacy self policy",
      "Legacy project policy",
    ]) {
      expect(screen).toContain(label);
    }
    expect(screen).toContain("on");
    for (const shot of screens) {
      for (const line of shot.split("\n")) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(100);
      }
    }
  });

  it("shows group tabs, filters root fields, and cycles tabs with Tab", () => {
    const { panel } = makeHarness({ visibleRows: 80 });
    let screen = render(panel);
    expect(screen).toContain("[All]");
    expect(screen).toContain("Storage & limits");
    expect(screen).toContain("Data directory");

    panel.handleInput("\t");
    screen = render(panel);
    expect(screen).toContain("[Storage & limits]");
    expect(screen).toContain("Data directory");
    expect(screen).not.toContain("Heuristic curation");

    panel.handleInput("\t");
    panel.handleInput("\t");
    panel.handleInput("\t");
    screen = render(panel);
    expect(screen).toContain("[Dream]");
    expect(screen).toContain("Dream model");
    expect(screen).not.toContain("Data directory");
    expect(screen).toContain("▎Dream model");

    panel.handleInput("\t");
    panel.handleInput("\t");
    panel.handleInput("\t");
    panel.handleInput("\t");
    panel.handleInput("\t");
    screen = render(panel);
    expect(screen).toContain("[All]");
    expect(screen).toContain("Data directory");

    panel.handleInput("\x1b[Z");
    screen = render(panel);
    expect(screen).toContain("[Write policy]");
  });

  it("keeps rendered height stable across group tabs and pads shorter tabs", () => {
    const { panel } = makeHarness();
    const baseline = panel.render(140).length;
    expect(baseline).toBe(18);
    for (let tab = 0; tab < 9; tab += 1) {
      const lines = panel.render(140);
      expect(lines.length).toBe(baseline);
      if (tab === 5) {
        const body = lines.slice(4, -2);
        expect(body).toHaveLength(12);
        const blankRows = body.filter((line) => line.replace(/[│\s]/g, "") === "");
        expect(blankRows).toHaveLength(8);
        expect(render(panel)).toContain("Semantic search provider");
      }
      panel.handleInput("\t");
    }
    expect(render(panel)).toContain("[All]");
  });

  it("scrolls the All tab within the fixed content height", () => {
    const { panel } = makeHarness();
    const baseline = panel.render(140).length;
    expect(baseline).toBe(18);
    expect(render(panel)).toContain(CONFIG_PATH);
    for (let step = 0; step < 45; step += 1) panel.handleInput(DOWN);
    const after = panel.render(140);
    expect(after).toHaveLength(baseline);
    const screen = after.join("\n");
    expect(screen).not.toContain("Memory data directory.");
    expect(screen).toContain("▎Legacy project policy");
    expect(screen).toContain("Write policy");
    for (let step = 0; step < 45; step += 1) panel.handleInput("\x1b[A");
    const back = panel.render(140);
    expect(back).toHaveLength(baseline);
    expect(back.join("\n")).toContain("▎Data directory");
    expect(back.join("\n")).not.toContain("Legacy project policy");
  });

  it("toggles a boolean, saves explicitly and reports the close result", async () => {
    const { panel, document, saved, results } = makeHarness();
    expect(valueAt(document, "curate.heuristics")).toBe(true);
    focus(panel, "Heuristic curation");
    panel.handleInput(ENTER);
    expect(valueAt(document, "curate.heuristics")).toBe(false);
    expect(render(panel)).toContain("(unsaved)");
    panel.handleInput("s");
    await flush();
    expect(saved).toHaveLength(1);
    expect(valueAt(saved[0] ?? {}, "curate.heuristics")).toBe(false);
    expect(render(panel)).toContain("Saved.");
    expect(render(panel)).toContain(`${CONFIG_PATH}.bak`);
    expect(render(panel)).not.toContain("(unsaved)");
    panel.handleInput(ESC);
    expect(panel.isFinished).toBe(true);
    expect(results).toEqual([
      {
        saved: true,
        changed: true,
        discarded: false,
        backupPath: `${CONFIG_PATH}.bak`,
      },
    ]);
  });

  it("validates integer edits inline and keeps the edit open on error", () => {
    const { panel, document } = makeHarness();
    focus(panel, "Index character limit");
    panel.handleInput(ENTER);
    expect(render(panel)).toContain("Edit Index character limit");
    panel.handleInput(CTRL_U);
    panel.handleInput("abc");
    panel.handleInput(ENTER);
    expect(render(panel)).toContain("Enter a positive whole number.");
    expect(valueAt(document, "limits.index")).toBe(12000);
    panel.handleInput(CTRL_U);
    panel.handleInput("15000");
    panel.handleInput(ENTER);
    expect(render(panel)).toContain("15000");
    expect(render(panel)).not.toContain("Edit Index character limit");
    expect(valueAt(document, "limits.index")).toBe(15000);
  });

  it("cycles enum fields and supports optional enum unset values", () => {
    const { panel, document } = makeHarness();
    focus(panel, "Global write policy");
    const initial = valueAt(document, "writePolicy.global");
    panel.handleInput(" ");
    expect(valueAt(document, "writePolicy.global")).not.toBe(initial);
    panel.handleInput(" ");
    panel.handleInput(" ");
    expect(valueAt(document, "writePolicy.global")).toBe(initial);

    focus(panel, "Legacy self policy");
    expect(render(panel)).toContain("(unset)");
    panel.handleInput(" ");
    expect(["off", "confirm", "auto"]).toContain(valueAt(document, "writePolicy.self"));
  });

  it("edits the dream model subpage, cycles thinking and clears to null", () => {
    const { panel, document } = makeHarness();
    focus(panel, "Dream model");
    panel.handleInput(ENTER);
    expect(render(panel)).toContain("disabled");
    panel.handleInput(ENTER);
    panel.handleInput("openai");
    panel.handleInput(ENTER);
    panel.handleInput(DOWN);
    panel.handleInput(ENTER);
    panel.handleInput("gpt-4");
    panel.handleInput(ENTER);
    expect(valueAt(document, "dream.model")).toEqual({
      provider: "openai",
      id: "gpt-4",
    });
    panel.handleInput(DOWN);
    panel.handleInput(ENTER);
    expect(typeof valueAt(document, "dream.model.thinking")).toBe("string");
    panel.handleInput("c");
    expect(valueAt(document, "dream.model")).toBeNull();
    expect(render(panel)).toContain("disabled");
    panel.handleInput(ESC);
    expect(render(panel)).toContain("▎Dream model");
  });

  it("edits domain lists and definitions, validates keys and preserves unknown keys", () => {
    const document = loadedDocument();
    document.customField = { keep: true };
    const { panel, saved } = makeHarness({ document });

    focus(panel, "Active domains");
    panel.handleInput(ENTER);
    panel.handleInput("a");
    panel.handleInput("alpha");
    panel.handleInput(ENTER);
    expect(valueAt(document, "domains.active")).toEqual(["alpha"]);
    panel.handleInput(ESC);

    focus(panel, "Domain definitions");
    panel.handleInput(ENTER);
    panel.handleInput("a");
    panel.handleInput("Bad Name");
    panel.handleInput(ENTER);
    expect(render(panel)).toContain("Use a lowercase domain name");
    panel.handleInput(CTRL_U);
    panel.handleInput("alpha");
    panel.handleInput(ENTER);
    panel.handleInput("Alpha domain");
    panel.handleInput(ENTER);
    expect(valueAt(document, "domains.definitions.alpha")).toBe("Alpha domain");
    panel.handleInput("k");
    panel.handleInput(CTRL_U);
    panel.handleInput("beta");
    panel.handleInput(ENTER);
    expect(valueAt(document, "domains.definitions.beta")).toBe("Alpha domain");
    expect(valueAt(document, "domains.definitions.alpha")).toBeUndefined();
    panel.handleInput(ESC);

    focus(panel, "Debug log path");
    panel.handleInput(ENTER);
    panel.handleInput("/tmp/dual-mem.log");
    panel.handleInput(ENTER);
    expect(valueAt(document, "debug.path")).toBe("/tmp/dual-mem.log");
    panel.handleInput(ENTER);
    panel.handleInput(CTRL_U);
    panel.handleInput(ENTER);
    expect(valueAt(document, "debug.path")).toBeUndefined();

    panel.handleInput("s");
    return flush().then(() => {
      expect(saved).toHaveLength(1);
      expect(saved[0]?.customField).toEqual({ keep: true });
      expect(valueAt(saved[0] ?? {}, "domains.definitions")).toEqual({ beta: "Alpha domain" });
    });
  });

  it("adds detectors, edits description, toggles OS and manages hostnames", () => {
    const { panel, document } = makeHarness();
    focus(panel, "Domain detectors");
    panel.handleInput(ENTER);
    panel.handleInput("a");
    panel.handleInput("rust");
    panel.handleInput(ENTER);
    expect(render(panel)).toContain("rust");
    expect(render(panel)).toContain("▎Description");
    expect(render(panel)).toContain("Domain detectors / rust");
    panel.handleInput(ENTER);
    panel.handleInput("Rust projects");
    panel.handleInput(ENTER);
    panel.handleInput(DOWN);
    panel.handleInput(ENTER);
    expect(render(panel)).toContain("OS");
    panel.handleInput(" ");
    panel.handleInput(DOWN);
    panel.handleInput(" ");
    panel.handleInput(ESC);
    panel.handleInput(DOWN);
    panel.handleInput(ENTER);
    panel.handleInput("a");
    panel.handleInput("devbox");
    panel.handleInput(ENTER);
    panel.handleInput(ESC);
    panel.handleInput(ESC);
    panel.handleInput(DOWN);
    panel.handleInput(ESC);
    expect(valueAt(document, "domains.detectors.rust")).toEqual({
      description: "Rust projects",
      os: ["linux", "macos"],
      hostname: ["devbox"],
    });
  });

  it("shows save failures and requires a second Esc to discard dirty drafts", async () => {
    const failure: MemoryResult<ConfigPanelSaveResult> = {
      ok: false,
      code: "E_INVALID",
      message: "Config validation failed: daily budget must be positive",
    };
    const { panel, results, saved } = makeHarness({ save: async () => failure });
    focus(panel, "Heuristic curation");
    panel.handleInput(ENTER);
    panel.handleInput("s");
    await flush();
    expect(saved).toHaveLength(0);
    expect(render(panel)).toContain("daily budget must be positive");
    expect(render(panel)).toContain("(unsaved)");
    panel.handleInput(ESC);
    expect(render(panel)).toContain("press Esc again to discard");
    expect(panel.isFinished).toBe(false);
    panel.handleInput(ESC);
    expect(panel.isFinished).toBe(true);
    expect(results).toEqual([{ saved: false, changed: false, discarded: true }]);
  });

  it("returns early when the edit subpage is cancelled without changes", () => {
    const { panel, document, results } = makeHarness();
    focus(panel, "Semantic search provider");
    panel.handleInput(ENTER);
    panel.handleInput(ENTER);
    panel.handleInput("echo");
    panel.handleInput(ENTER);
    panel.handleInput(DOWN);
    panel.handleInput(ENTER);
    panel.handleInput("a");
    panel.handleInput("hello");
    panel.handleInput(ENTER);
    expect(valueAt(document, "semantic.provider")).toEqual({
      command: "echo",
      args: ["hello"],
    });
    panel.handleInput(ESC);
    panel.handleInput("c");
    expect(valueAt(document, "semantic.provider")).toBeNull();
    panel.handleInput(ESC);
    panel.handleInput(ESC);
    expect(results).toEqual([{ saved: false, changed: false, discarded: false }]);
    expect(panel.isFinished).toBe(true);
  });
});
