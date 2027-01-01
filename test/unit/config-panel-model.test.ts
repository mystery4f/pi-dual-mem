/**
 * Config panel model behavior without rendering: page stack commands, edit
 * buffers, validation dispatch, document mutations, dirty tracking, save
 * baselines and close/discard transitions.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { defaultUserConfig, SCHEMA_URL } from "../../src/config.js";
import type { MemoryResult } from "../../src/store.js";
import {
  type ConfigPanelKeybindings,
  ConfigPanelModel,
  type ConfigPanelResult,
  type ConfigPanelSaveResult,
  rootFieldsForTab,
} from "../../src/ui/config-panel-model.js";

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

function loadedDocument(): Record<string, unknown> {
  return {
    $schema: SCHEMA_URL,
    ...defaultUserConfig("/tmp/pi-agent", "/tmp/home"),
  };
}

function rootFieldIndex(path: string): number {
  const index = rootFieldsForTab(0).findIndex((field) => field.path === path);
  if (index < 0) throw new Error(`Missing root field: ${path}`);
  return index;
}

function focusRootField(model: ConfigPanelModel, path: string): void {
  model.move(rootFieldIndex(path));
}

interface ModelHarness {
  model: ConfigPanelModel;
  document: Record<string, unknown>;
  results: ConfigPanelResult[];
  saved: Record<string, unknown>[];
}

function makeModel(
  options: {
    save?: (document: Record<string, unknown>) => Promise<MemoryResult<ConfigPanelSaveResult>>;
  } = {},
): ModelHarness {
  const document = loadedDocument();
  const results: ConfigPanelResult[] = [];
  const saved: Record<string, unknown>[] = [];
  const model = new ConfigPanelModel({
    document,
    keybindings,
    save:
      options.save ??
      (async (draft) => {
        saved.push(structuredClone(draft));
        return {
          ok: true,
          value: { changed: true, backupPath: "/tmp/pi-agent/pi-dual-mem.json.bak" },
        };
      }),
    done: (result) => results.push(result),
  });
  return { model, document, results, saved };
}

describe("ConfigPanelModel", () => {
  it("starts clean on the root All tab and moves, confirms and cancels edits", () => {
    const { model, document } = makeModel();
    expect(model.isDirty).toBe(false);
    expect(model.snapshot()).toMatchObject({
      dirty: false,
      finished: false,
      page: { kind: "root", tab: 0, cursor: 0 },
    });

    focusRootField(model, "limits.index");
    expect(model.snapshot().page).toMatchObject({
      kind: "root",
      cursor: rootFieldIndex("limits.index"),
    });
    model.confirm();
    expect(model.snapshot().edit).toEqual({
      title: "Index character limit",
      buffer: "12000",
    });

    model.handleInput(CTRL_U);
    model.handleInput("abc");
    model.confirm();
    expect(model.snapshot().status).toEqual({
      text: "Enter a positive whole number.",
      tone: "error",
    });
    expect(model.snapshot().edit?.title).toBe("Index character limit");
    expect(model.isDirty).toBe(false);

    model.cancel();
    expect(model.snapshot().edit).toBeUndefined();
    expect(model.snapshot().status).toBeUndefined();

    model.confirm();
    model.handleInput(CTRL_U);
    model.handleInput("15000");
    model.confirm();
    expect(model.snapshot().edit).toBeUndefined();
    expect(document.limits).toMatchObject({ index: 15000 });
    expect(model.isDirty).toBe(true);
  });

  it("switches group tabs, opens list pages and edits through validation", () => {
    const { model, document } = makeModel();
    model.handleInput("\t");
    expect(model.snapshot().page).toMatchObject({ kind: "root", tab: 1, cursor: 0 });
    model.handleInput("\x1b[Z");
    expect(model.snapshot().page).toMatchObject({ kind: "root", tab: 0, cursor: 0 });

    focusRootField(model, "domains.defaults");
    model.confirm();
    expect(model.snapshot().page).toMatchObject({
      kind: "list",
      path: "domains.defaults",
      title: "Default domains",
      cursor: 0,
    });
    model.handleInput("a");
    model.handleInput("Bad Name");
    model.confirm();
    expect(model.snapshot().status?.text).toContain("Use a lowercase domain name");
    expect(model.snapshot().edit?.title).toBe("Default domains — new item");

    model.handleInput(CTRL_U);
    model.handleInput("alpha");
    model.handleInput(ENTER);
    expect(document.domains).toMatchObject({ defaults: ["alpha"] });
    expect(model.snapshot().edit).toBeUndefined();
    expect(model.snapshot().page).toMatchObject({ kind: "list", cursor: 0 });

    model.cancel();
    expect(model.snapshot().page).toMatchObject({ kind: "root" });
  });

  it("validates map keys, chains to value edits and keeps unknown keys", () => {
    const { model, document } = makeModel();
    document.customField = { keep: true };
    focusRootField(model, "domains.definitions");
    model.confirm();
    model.handleInput("a");
    model.handleInput("Bad Name");
    model.confirm();
    expect(model.snapshot().status?.text).toContain("Use a lowercase domain name");
    model.handleInput(CTRL_U);
    model.handleInput("alpha");
    model.confirm();
    expect(model.snapshot().edit?.title).toBe("Value for alpha");
    model.confirm();
    expect(model.snapshot().status).toEqual({
      text: "Value cannot be empty.",
      tone: "error",
    });
    model.handleInput("Alpha domain");
    model.confirm();
    expect(document.domains).toMatchObject({ definitions: { alpha: "Alpha domain" } });
    expect(document.customField).toEqual({ keep: true });
    expect(model.isDirty).toBe(true);
  });

  it("scrolls kept rows into view and clamps the offset", () => {
    const { model } = makeModel();
    model.move(20);
    const rows = Array.from({ length: 40 }, (_, index) => index);
    expect(model.ensureVisible(rows, 10)).toBeGreaterThan(0);
    model.move(-20);
    expect(model.ensureVisible(rows, 10)).toBeGreaterThanOrEqual(0);
  });

  it("updates dirty state on save success and reports the close result", async () => {
    const { model, document, saved, results } = makeModel();
    focusRootField(model, "curate.heuristics");
    model.confirm();
    expect(document.curate).toMatchObject({ heuristics: false });
    expect(model.isDirty).toBe(true);

    await model.save();
    expect(saved).toHaveLength(1);
    expect(saved[0]?.curate).toMatchObject({ heuristics: false });
    expect(model.isDirty).toBe(false);
    expect(model.snapshot().status).toEqual({
      text: "Saved. Backup: /tmp/pi-agent/pi-dual-mem.json.bak",
      tone: "success",
    });

    model.handleInput(ESC);
    expect(model.isFinished).toBe(true);
    expect(results).toEqual([
      {
        saved: true,
        changed: true,
        discarded: false,
        backupPath: "/tmp/pi-agent/pi-dual-mem.json.bak",
      },
    ]);
  });

  it("keeps the draft dirty on save failure and requires a second cancel", async () => {
    const failure: MemoryResult<ConfigPanelSaveResult> = {
      ok: false,
      code: "E_INVALID",
      message: "Config validation failed: daily budget must be positive",
    };
    const { model, results } = makeModel({ save: async () => failure });
    focusRootField(model, "curate.heuristics");
    model.confirm();
    await model.save();
    expect(model.snapshot().status).toEqual({
      text: "Config validation failed: daily budget must be positive",
      tone: "error",
    });
    expect(model.isDirty).toBe(true);

    model.cancel();
    expect(model.snapshot().status?.text).toContain("press Esc again to discard");
    expect(model.isFinished).toBe(false);
    model.cancel();
    expect(model.isFinished).toBe(true);
    expect(results).toEqual([{ saved: false, changed: false, discarded: true }]);
  });

  it("applies a save result directly through saveState", () => {
    const { model, document } = makeModel();
    focusRootField(model, "curate.heuristics");
    model.confirm();
    const snapshot = JSON.stringify(document);
    model.saveState(snapshot, { ok: true, value: { changed: false } });
    expect(model.isDirty).toBe(false);
    expect(model.snapshot().status).toEqual({
      text: "No changes to save.",
      tone: "success",
    });
  });

  it("ignores input once finished and supports down/up key bindings", () => {
    const { model } = makeModel();
    model.handleInput(DOWN);
    expect(model.snapshot().page).toMatchObject({ kind: "root", cursor: 1 });
    model.handleInput("\x1b[A");
    expect(model.snapshot().page).toMatchObject({ kind: "root", cursor: 0 });
    model.cancel();
    expect(model.isFinished).toBe(true);
    model.handleInput(DOWN);
    expect(model.snapshot().page).toMatchObject({ kind: "root", cursor: 0 });
  });
  it("preserves schema-driven detector templates, empty OS removal and old map titles", () => {
    const definitions = makeModel();
    focusRootField(definitions.model, "domains.definitions");
    definitions.model.confirm();
    definitions.model.handleInput("a");
    expect(definitions.model.snapshot().edit?.title).toBe("New key");
    definitions.model.cancel();

    const { model, document } = makeModel();

    focusRootField(model, "domains.detectors");
    model.confirm();
    model.handleInput("a");
    expect(model.snapshot().edit?.title).toBe("New detector name");
    model.handleInput("rust");
    model.confirm();
    expect(document.domains).toMatchObject({ detectors: { rust: { description: "" } } });
    expect(model.snapshot().edit).toBeUndefined();

    model.move(1);
    model.confirm();
    model.handleInput(" ");
    expect(
      (document.domains as { detectors: { rust: Record<string, unknown> } }).detectors.rust.os,
    ).toEqual(["linux"]);
    model.handleInput(" ");
    expect(
      (document.domains as { detectors: { rust: Record<string, unknown> } }).detectors.rust,
    ).not.toHaveProperty("os");
  });

  it("keeps the semantic provider args page title", () => {
    const { model } = makeModel();
    focusRootField(model, "semantic.provider");
    model.confirm();
    model.move(1);
    model.confirm();
    expect(model.snapshot().page).toMatchObject({ kind: "list", title: "Semantic provider args" });
  });

  it("reports thrown save errors with the config prefix", async () => {
    const { model } = makeModel({
      save: async () => {
        throw new Error("boom");
      },
    });
    focusRootField(model, "curate.heuristics");
    model.confirm();
    await model.save();
    expect(model.snapshot().status).toEqual({ text: "Could not save config: boom", tone: "error" });
  });
});
