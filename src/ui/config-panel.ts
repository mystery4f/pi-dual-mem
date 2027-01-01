/**
 * Interactive editor for the global user config file. It runs in the editor
 * slot through `ctx.ui.custom()` (no overlay), edits a draft and writes only
 * on explicit save. Rendering and generic page behavior come from
 * `@mystery4f/pi-settings`; this module supplies dual-mem's display hooks.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  displayScalar,
  type EditorRenderHooks,
  type EditorRow,
  type EditorSnapshot,
  getPath,
  isRecord,
  type PageThemeToken,
  SettingsEditorPanel,
  type SettingsPageTheme,
} from "@mystery4f/pi-settings/ui";
import type { MemoryResult } from "../store.js";
import {
  type ConfigPanelKeybindings,
  ConfigPanelModel,
  type ConfigPanelResult,
  type ConfigPanelSaveResult,
} from "./config-panel-model.js";

export type {
  ConfigPanelEditView,
  ConfigPanelKeybindings,
  ConfigPanelResult,
  ConfigPanelSaveResult,
  ConfigPanelSnapshot,
  ConfigPanelStatus,
  RootField,
} from "./config-panel-model.js";
export { activeRootTabLabel, ROOT_GROUP_TABS, rootFieldsForTab } from "./config-panel-model.js";

export interface ConfigPanelOptions {
  readonly theme: Theme;
  readonly keybindings: ConfigPanelKeybindings;
  readonly configPath: string;
  readonly document: Record<string, unknown>;
  readonly save: (
    document: Record<string, unknown>,
  ) => Promise<MemoryResult<ConfigPanelSaveResult>>;
  readonly done: (result: ConfigPanelResult) => void;
  readonly requestRender?: () => void;
  readonly visibleRows?: number;
}

function isCollectionNode(node: EditorRow["node"]): node is NonNullable<EditorRow["node"]> & {
  readonly kind: "collection";
} {
  return node !== undefined && "kind" in node && node.kind === "collection";
}

export class ConfigPanel {
  readonly capturesViewportInput = true;
  private readonly model: ConfigPanelModel;
  private readonly panel: SettingsEditorPanel;

  constructor(options: ConfigPanelOptions) {
    this.model = new ConfigPanelModel({
      document: options.document,
      keybindings: options.keybindings,
      save: options.save,
      done: options.done,
      requestRender: options.requestRender,
    });
    const theme: SettingsPageTheme = {
      fg: (token, text) => {
        const mapped: PageThemeToken = token === "title" ? "title" : token;
        const color = mapped === "title" ? "toolTitle" : mapped;
        return options.theme.fg(color as Parameters<Theme["fg"]>[0], text);
      },
      bold: (text) => (typeof options.theme.bold === "function" ? options.theme.bold(text) : text),
      inverse: (text) =>
        typeof options.theme.inverse === "function" ? options.theme.inverse(text) : text,
    };
    this.panel = new SettingsEditorPanel({
      theme,
      model: this.model,
      configPath: options.configPath,
      visibleRows: options.visibleRows ?? 12,
      hooks: this.buildHooks(),
    });
  }

  get isFinished(): boolean {
    return this.panel.isFinished;
  }

  get dirty(): boolean {
    return this.panel.dirty;
  }

  invalidate(): void {
    this.panel.invalidate();
  }

  handleInput(data: string): void {
    this.panel.handleInput(data);
  }

  render(width: number): readonly string[] {
    return this.panel.render(width);
  }

  private raw(path: string): unknown {
    return getPath(this.model.documentRef, path);
  }

  private buildHooks(): EditorRenderHooks {
    return {
      title: (snapshot, defaultTitle) => this.title(snapshot, defaultTitle),
      hint: (snapshot, defaultHint) => this.hint(snapshot, defaultHint),
      banner: (snapshot) => this.banner(snapshot),
      mapEntryText: (row) => this.mapEntryText(row),
      rootValue: (row) => this.rootValue(row),
      fieldValue: (row) => this.fieldValue(row),
    };
  }

  private title(snapshot: EditorSnapshot, defaultTitle: string): string {
    const page = snapshot.page;
    const dirty = snapshot.dirty ? " (unsaved)" : "";
    if (page.kind === "fields" && page.key === "semantic.provider") {
      return `Config${dirty} · Semantic provider`;
    }
    if (page.kind === "fields" && page.key === "domains.detectors" && page.entryKey !== undefined) {
      return `Config${dirty} · Domain detectors / ${page.entryKey}`;
    }
    if (page.kind === "checklist" && page.key.endsWith(".os")) {
      return `Config${dirty} · Domain detectors${page.entryKey !== undefined ? ` / ${page.entryKey}` : ""} / OS`;
    }
    return defaultTitle;
  }

  private hint(snapshot: EditorSnapshot, defaultHint: string): string {
    const page = snapshot.page;
    if (page.kind === "fields") {
      if (page.key === "dream.model") {
        return "↑↓ move · Enter edit/cycle · c clear model · s save · Esc back";
      }
      if (page.key === "semantic.provider") {
        return "↑↓ move · Enter edit/open · c clear provider · s save · Esc back";
      }
    }
    return defaultHint;
  }

  private banner(snapshot: EditorSnapshot): string | undefined {
    const page = snapshot.page;
    if (page.kind !== "fields") return undefined;
    if (page.key === "domains.detectors") {
      return "Set a description and at least one OS or hostname.";
    }
    if (page.key === "dream.model") {
      const raw = this.raw("dream.model");
      if (raw === null || raw === undefined) return "disabled — dream.model is null";
      return undefined;
    }
    if (page.key === "semantic.provider") {
      const raw = this.raw("semantic.provider");
      if (raw === null || raw === undefined) return "disabled — semantic.provider is null";
      return undefined;
    }
    return undefined;
  }

  private mapEntryText(row: EditorRow): string | undefined {
    const page = this.model.snapshot().page;
    if (page.kind !== "map") return undefined;
    if (page.key === "domains.detectors") {
      const rule = isRecord(row.value) ? row.value : {};
      const description =
        typeof rule.description === "string" ? rule.description : "(missing description)";
      return `${row.label} — ${description}`;
    }
    return `${row.label} → ${displayScalar(row.value)}`;
  }

  private listSummary(path: string, row: EditorRow): string {
    const value = row.value ?? this.raw(path);
    if (!Array.isArray(value)) return value === undefined ? "none" : displayScalar(value);
    if (value.length === 0) return "none";
    const items = value.slice(0, 3).map(displayScalar);
    return `${value.length}: ${items.join(", ")}${value.length > 3 ? " …" : ""}`;
  }

  private mapSummary(path: string, row: EditorRow): string {
    const value = row.value ?? this.raw(path);
    if (!isRecord(value)) return value === undefined ? "none" : displayScalar(value);
    const keys = Object.keys(value);
    if (keys.length === 0) return "none";
    return `${keys.length}: ${keys.slice(0, 3).join(", ")}${keys.length > 3 ? " …" : ""}`;
  }

  private rootValue(row: EditorRow): string | undefined {
    if (!isCollectionNode(row.node)) return undefined;
    switch (row.path) {
      case "domains.defaults":
      case "domains.active":
        return this.listSummary(row.path, row);
      case "domains.definitions":
      case "project.aliases":
        return this.mapSummary(row.path, row);
      case "domains.detectors": {
        const value = row.value ?? this.raw(row.path);
        if (!isRecord(value)) return value === undefined ? "none" : displayScalar(value);
        const names = Object.keys(value);
        if (names.length === 0) return "none";
        return `${names.length}: ${names.slice(0, 3).join(", ")}${names.length > 3 ? " …" : ""}`;
      }
      case "dream.model": {
        const raw = row.value ?? this.raw(row.path);
        if (raw === null || raw === undefined) return "disabled";
        if (!isRecord(raw)) return displayScalar(raw);
        const provider =
          typeof raw.provider === "string" && raw.provider !== "" ? raw.provider : "?";
        const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : "?";
        const thinking =
          typeof raw.thinking === "string" && raw.thinking !== "" ? ` / ${raw.thinking}` : "";
        return `${provider} / ${id}${thinking}`;
      }
      case "semantic.provider": {
        const raw = row.value ?? this.raw(row.path);
        if (raw === null || raw === undefined) return "disabled";
        if (!isRecord(raw)) return displayScalar(raw);
        const command = typeof raw.command === "string" && raw.command !== "" ? raw.command : "?";
        const args = Array.isArray(raw.args) ? raw.args.length : 0;
        return `${command}${args > 0 ? ` (${args} args)` : ""}`;
      }
      default:
        return undefined;
    }
  }

  private fieldValue(row: EditorRow): string | undefined {
    if (isCollectionNode(row.node)) {
      const value = row.value;
      if (row.node.control === "checklist") {
        return Array.isArray(value) && value.length > 0
          ? value.map(displayScalar).join(", ")
          : "(not set)";
      }
      if (row.path.endsWith(".hostname")) {
        return Array.isArray(value) && value.length > 0
          ? value.map(displayScalar).join(", ")
          : "(not set)";
      }
      if (row.path.endsWith(".args")) {
        if (!Array.isArray(value)) return "(unset)";
        return `${value.length} arg${value.length === 1 ? "" : "s"}`;
      }
      return row.summary ?? row.display ?? "(unset)";
    }
    return undefined;
  }
}
