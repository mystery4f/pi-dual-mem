/**
 * Interactive editor for the global user config file. It runs in the editor
 * slot through `ctx.ui.custom()` (no overlay), edits a draft and writes only
 * on explicit save. Lists, maps and nested objects use small subpages so every
 * user setting can be changed without hand-editing JSON.
 *
 * Rendering and layout builders live here; page state, input handling and
 * document mutations are delegated to `ConfigPanelModel` (ADR-0093).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { clipWidth } from "../display-text.js";
import { DETECTOR_OS_VALUES } from "../domain-detector.js";
import type { MemoryResult } from "../store.js";
import {
  detectorEntries,
  detectorHostnames,
  detectorOs,
  detectorRule,
  displayScalar,
  dreamModel,
  getPath,
  isRecord,
  listItems,
  mapEntries,
  semanticProvider,
} from "./config-document.js";
import {
  activeRootTabLabel,
  type ConfigPage,
  type ConfigPanelEditView,
  type ConfigPanelKeybindings,
  ConfigPanelModel,
  type ConfigPanelResult,
  type ConfigPanelSaveResult,
  type ConfigPanelStatus,
  ROOT_GROUP_TABS,
  type RootField,
  rootFieldsForTab,
} from "./config-panel-model.js";
import {
  assembleSections,
  fixedContentHeight,
  type LineBlock,
  padToHeight,
  padToWidth,
} from "./layout.js";

export type {
  ConfigPanelEditView,
  ConfigPanelKeybindings,
  ConfigPanelResult,
  ConfigPanelSaveResult,
  ConfigPanelStatus,
} from "./config-panel-model.js";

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

interface LayoutLine {
  readonly text: string;
  readonly row?: number;
}

function tailToWidth(text: string, width: number): string {
  if (width <= 0) return "";
  if (visibleWidth(text) <= width) return text;
  let tail = "";
  for (const char of Array.from(text).reverse()) {
    const next = char + tail;
    if (visibleWidth(next) + 1 > width) break;
    tail = next;
  }
  return `…${tail}`;
}

function configRowLines(theme: Theme, text: string, contentWidth: number): string[] {
  return wrapTextWithAnsi(text, contentWidth).map(
    (wrapped) =>
      `${theme.fg("border", "│")} ${padToWidth(wrapped, contentWidth)} ${theme.fg("border", "│")}`,
  );
}

function buildConfigHeader(theme: Theme, titleText: string, safeWidth: number): LineBlock {
  const title = theme.fg("toolTitle", titleText);
  const titleWidth = Math.max(1, safeWidth - 6);
  const fittedTitle = clipWidth(title, titleWidth);
  const filler = "─".repeat(Math.max(1, safeWidth - 5 - visibleWidth(fittedTitle)));
  return [`${theme.fg("border", "╭─ ")}${fittedTitle}${theme.fg("border", ` ${filler}╮`)}`];
}

function buildConfigTabs(theme: Theme, activeTab: string, contentWidth: number): LineBlock {
  const text = ROOT_GROUP_TABS.map((tab) =>
    tab === activeTab ? theme.fg("accent", `[${tab}]`) : theme.fg("muted", tab),
  ).join("  ");
  return configRowLines(theme, text, contentWidth);
}

interface ConfigBodyState {
  readonly theme: Theme;
  readonly page: ConfigPage;
  readonly layout: readonly LayoutLine[];
  readonly scroll: number;
  readonly contentHeight: number;
  readonly contentWidth: number;
}

function buildConfigBody(state: ConfigBodyState): LineBlock {
  const { theme, page, layout, scroll, contentHeight, contentWidth } = state;
  const visible = layout
    .slice(scroll, scroll + contentHeight)
    .map((entry) => clipWidth(entry.text, contentWidth));
  const body = page.kind === "root" ? padToHeight(visible, contentHeight) : padToHeight(visible, 1);
  return body.flatMap((line) => configRowLines(theme, line, contentWidth));
}

function buildConfigStatus(
  theme: Theme,
  status: ConfigPanelStatus | undefined,
  contentWidth: number,
): LineBlock {
  if (status === undefined) return [];
  const color = status.tone === "error" ? "error" : status.tone === "success" ? "success" : "muted";
  const statusLines = wrapTextWithAnsi(theme.fg(color, status.text), contentWidth).slice(0, 4);
  return statusLines.flatMap((line) => configRowLines(theme, line, contentWidth));
}

interface ConfigFooterState {
  readonly theme: Theme;
  readonly edit: ConfigPanelEditView | undefined;
  readonly contentWidth: number;
  readonly safeWidth: number;
  readonly hintText: string;
}

function buildConfigFooter(state: ConfigFooterState): LineBlock {
  const { theme, edit, contentWidth, safeWidth, hintText } = state;
  const lines: string[] = [];
  if (edit !== undefined) {
    const prefix = `Edit ${edit.title}: `;
    const available = Math.max(1, contentWidth - visibleWidth(prefix) - 1);
    lines.push(
      ...configRowLines(
        theme,
        `${theme.fg("accent", prefix)}${tailToWidth(edit.buffer, available)}▏`,
        contentWidth,
      ),
      ...configRowLines(
        theme,
        theme.fg("muted", "Enter confirm · Esc cancel · Ctrl+U clear"),
        contentWidth,
      ),
    );
  } else {
    lines.push(...configRowLines(theme, theme.fg("muted", hintText), contentWidth));
  }
  lines.push(theme.fg("border", `╰${"─".repeat(Math.max(1, safeWidth - 2))}╯`));
  return lines;
}

export class ConfigPanel implements Component {
  readonly capturesViewportInput = true;
  private readonly options: ConfigPanelOptions;
  private readonly document: Record<string, unknown>;
  private readonly theme: Theme;
  private readonly visibleRows: number;
  private readonly model: ConfigPanelModel;

  constructor(options: ConfigPanelOptions) {
    this.options = options;
    this.document = options.document;
    this.theme = options.theme;
    this.visibleRows = Math.max(1, Math.floor(options.visibleRows ?? 12));
    this.model = new ConfigPanelModel({
      document: options.document,
      keybindings: options.keybindings,
      save: options.save,
      done: options.done,
      requestRender: options.requestRender,
    });
  }

  get isFinished(): boolean {
    return this.model.isFinished;
  }

  get dirty(): boolean {
    return this.model.isDirty;
  }

  invalidate(): void {}

  handleInput(data: string): void {
    this.model.handleInput(data);
  }

  render(width: number): readonly string[] {
    const safeWidth = Math.max(24, Math.floor(width));
    const contentWidth = Math.max(1, safeWidth - 4);
    const snapshot = this.model.snapshot();
    const page = snapshot.page;
    const layout = this.buildLayout(page);
    const contentHeight = this.contentHeight(page);
    const scroll = this.model.ensureVisible(
      layout.map((entry) => entry.row),
      contentHeight,
    );

    const header = buildConfigHeader(this.theme, this.titleText(page, snapshot.dirty), safeWidth);
    const tabs =
      page.kind === "root"
        ? buildConfigTabs(this.theme, activeRootTabLabel(page.tab), contentWidth)
        : undefined;
    const body = buildConfigBody({
      theme: this.theme,
      page,
      layout,
      scroll,
      contentHeight,
      contentWidth,
    });
    const status = buildConfigStatus(this.theme, snapshot.status, contentWidth);
    const footer = buildConfigFooter({
      theme: this.theme,
      edit: snapshot.edit,
      contentWidth,
      safeWidth,
      hintText: this.footerHint(page),
    });
    return assembleSections({ header, tabs, body, status, footer });
  }

  private buildLayout(page: ConfigPage): LayoutLine[] {
    switch (page.kind) {
      case "root": {
        const lines: LayoutLine[] = [{ text: this.theme.fg("muted", this.options.configPath) }];
        let lastGroup = "";
        rootFieldsForTab(page.tab).forEach((field, index) => {
          if (field.group !== lastGroup) {
            lines.push({ text: this.theme.fg("accent", field.group) });
            lastGroup = field.group;
          }
          const focused = index === page.cursor;
          const cursor = focused ? this.theme.fg("accent", "❯") : " ";
          const label = field.label.padEnd(30);
          const labelText = focused ? this.theme.fg("accent", label) : label;
          const value = this.rootDisplay(field);
          const coloredValue =
            value === "(unset)" || value === "disabled" ? this.theme.fg("muted", value) : value;
          lines.push({ text: `${cursor} ${labelText} ${coloredValue}`, row: index });
        });
        return lines;
      }
      case "list": {
        const items = listItems(this.document, page.path);
        if (items.length === 0)
          return [{ text: this.theme.fg("muted", "(empty — press a to add)") }];
        return items.map((item, index) => {
          const focused = index === page.cursor;
          const cursor = focused ? this.theme.fg("accent", "❯") : " ";
          return {
            text: `${cursor} ${focused ? this.theme.fg("accent", item) : item}`,
            row: index,
          };
        });
      }
      case "map": {
        const entries = mapEntries(this.document, page.path);
        if (entries.length === 0)
          return [{ text: this.theme.fg("muted", "(none defined — press a to add)") }];
        return entries.map(([key, value], index) => {
          const focused = index === page.cursor;
          const cursor = focused ? this.theme.fg("accent", "❯") : " ";
          const text = `${key} → ${displayScalar(value)}`;
          return {
            text: `${cursor} ${focused ? this.theme.fg("accent", text) : text}`,
            row: index,
          };
        });
      }
      case "detectors": {
        const entries = detectorEntries(this.document);
        if (entries.length === 0)
          return [{ text: this.theme.fg("muted", "(none defined — press a to add)") }];
        return entries.map(([name, raw], index) => {
          const focused = index === page.cursor;
          const cursor = focused ? this.theme.fg("accent", "❯") : " ";
          const rule = isRecord(raw) ? raw : {};
          const description =
            typeof rule.description === "string" ? rule.description : "(missing description)";
          const text = `${name} — ${description}`;
          return {
            text: `${cursor} ${focused ? this.theme.fg("accent", text) : text}`,
            row: index,
          };
        });
      }
      case "detector": {
        const rule = detectorRule(this.document, page.name);
        const os = detectorOs(this.document, page.name);
        const hostnames = detectorHostnames(this.document, page.name);
        const rows: Array<[string, string]> = [
          ["Description", displayScalar(rule.description)],
          ["OS", os.length === 0 ? "(not set)" : os.join(", ")],
          ["Hostnames", hostnames.length === 0 ? "(not set)" : hostnames.join(", ")],
        ];
        const lines: LayoutLine[] = [
          { text: this.theme.fg("muted", "Set a description and at least one OS or hostname.") },
        ];
        rows.forEach(([label, value], index) => {
          const focused = index === page.cursor;
          const cursor = focused ? this.theme.fg("accent", "❯") : " ";
          const text = `${label.padEnd(14)} ${value}`;
          lines.push({
            text: `${cursor} ${focused ? this.theme.fg("accent", text) : text}`,
            row: index,
          });
        });
        return lines;
      }
      case "os": {
        const selected = detectorOs(this.document, page.name);
        return DETECTOR_OS_VALUES.map((os, index) => {
          const focused = index === page.cursor;
          const cursor = focused ? this.theme.fg("accent", "❯") : " ";
          const checkbox = this.theme.fg(
            selected.includes(os) ? "success" : "muted",
            selected.includes(os) ? "[x]" : "[ ]",
          );
          const text = `${checkbox} ${os}`;
          return {
            text: `${cursor} ${focused ? this.theme.fg("accent", text) : text}`,
            row: index,
          };
        });
      }
      case "model": {
        const model = dreamModel(this.document);
        const lines: LayoutLine[] = [];
        if (model === undefined)
          lines.push({ text: this.theme.fg("muted", "disabled — dream.model is null") });
        const rows: Array<[string, string]> = [
          ["Provider", displayScalar(model?.provider)],
          ["Model ID", displayScalar(model?.id)],
          ["Thinking", displayScalar(model?.thinking)],
        ];
        rows.forEach(([label, value], index) => {
          const focused = index === page.cursor;
          const cursor = focused ? this.theme.fg("accent", "❯") : " ";
          const text = `${label.padEnd(14)} ${value}`;
          lines.push({
            text: `${cursor} ${focused ? this.theme.fg("accent", text) : text}`,
            row: index,
          });
        });
        return lines;
      }
      case "semantic": {
        const provider = semanticProvider(this.document);
        const lines: LayoutLine[] = [];
        if (provider === undefined)
          lines.push({ text: this.theme.fg("muted", "disabled — semantic.provider is null") });
        const args = provider?.args;
        const argsLabel = Array.isArray(args)
          ? `${args.length} arg${args.length === 1 ? "" : "s"}`
          : "(unset)";
        const rows: Array<[string, string]> = [
          ["Command", displayScalar(provider?.command)],
          ["Args", argsLabel],
        ];
        rows.forEach(([label, value], index) => {
          const focused = index === page.cursor;
          const cursor = focused ? this.theme.fg("accent", "❯") : " ";
          const text = `${label.padEnd(14)} ${value}`;
          lines.push({
            text: `${cursor} ${focused ? this.theme.fg("accent", text) : text}`,
            row: index,
          });
        });
        return lines;
      }
    }
  }

  private rootDisplay(field: RootField): string {
    if (field.kind === "open") return this.openSummary(field.page);
    const raw = getPath(this.document, field.path);
    const value = raw === undefined && field.fallback !== undefined ? field.fallback : raw;
    if (field.kind === "optional-enum")
      return value === undefined ? "(unset)" : displayScalar(value);
    if (field.kind === "enum") {
      return value === undefined
        ? `${String(field.fallback ?? "")} (default)`
        : displayScalar(value);
    }
    return displayScalar(value);
  }

  private openSummary(page: RootField["page"] | undefined): string {
    switch (page) {
      case "defaults":
        return this.listSummary("domains.defaults");
      case "active":
        return this.listSummary("domains.active");
      case "definitions":
        return this.mapSummary("domains.definitions");
      case "aliases":
        return this.mapSummary("project.aliases");
      case "detectors": {
        const entries = detectorEntries(this.document);
        if (entries.length === 0) return "none";
        const names = entries.slice(0, 3).map(([name]) => name);
        return `${entries.length}: ${names.join(", ")}${entries.length > 3 ? " …" : ""}`;
      }
      case "model": {
        const raw = getPath(this.document, "dream.model");
        if (raw === null || raw === undefined) return "disabled";
        if (!isRecord(raw)) return displayScalar(raw);
        const provider =
          typeof raw.provider === "string" && raw.provider !== "" ? raw.provider : "?";
        const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : "?";
        const thinking =
          typeof raw.thinking === "string" && raw.thinking !== "" ? ` / ${raw.thinking}` : "";
        return `${provider} / ${id}${thinking}`;
      }
      case "semantic": {
        const raw = getPath(this.document, "semantic.provider");
        if (raw === null || raw === undefined) return "disabled";
        if (!isRecord(raw)) return displayScalar(raw);
        const command = typeof raw.command === "string" && raw.command !== "" ? raw.command : "?";
        const args = Array.isArray(raw.args) ? raw.args.length : 0;
        return `${command}${args > 0 ? ` (${args} args)` : ""}`;
      }
      default:
        return "";
    }
  }

  private listSummary(path: string): string {
    const raw = getPath(this.document, path);
    if (!Array.isArray(raw)) return raw === undefined ? "none" : displayScalar(raw);
    if (raw.length === 0) return "none";
    const items = raw.slice(0, 3).map(displayScalar);
    return `${raw.length}: ${items.join(", ")}${raw.length > 3 ? " …" : ""}`;
  }

  private mapSummary(path: string): string {
    const raw = getPath(this.document, path);
    if (!isRecord(raw)) return raw === undefined ? "none" : displayScalar(raw);
    const keys = Object.keys(raw);
    if (keys.length === 0) return "none";
    return `${keys.length}: ${keys.slice(0, 3).join(", ")}${keys.length > 3 ? " …" : ""}`;
  }

  private titleText(page: ConfigPage, dirtyNow: boolean): string {
    const dirty = dirtyNow ? " (unsaved)" : "";
    switch (page.kind) {
      case "root":
        return `Config${dirty}`;
      case "list":
        return `Config${dirty} · ${page.title} (${listItems(this.document, page.path).length})`;
      case "map":
        return `Config${dirty} · ${page.title} (${mapEntries(this.document, page.path).length})`;
      case "detectors":
        return `Config${dirty} · Domain detectors (${detectorEntries(this.document).length})`;
      case "detector":
        return `Config${dirty} · Domain detectors / ${page.name}`;
      case "os":
        return `Config${dirty} · Domain detectors / ${page.name} / OS`;
      case "model":
        return `Config${dirty} · Dream model`;
      case "semantic":
        return `Config${dirty} · Semantic provider`;
    }
  }

  private footerHint(page: ConfigPage): string {
    switch (page.kind) {
      case "root":
        return "↑↓ move · Tab group · Enter edit/open · Space toggle · s save · Esc close";
      case "list":
        return "↑↓ move · Enter edit · a add · d delete · s save · Esc back";
      case "map":
        return "↑↓ move · Enter edit · k rename · a add · d delete · s save · Esc back";
      case "detectors":
        return "↑↓ move · Enter open · a add · d delete · s save · Esc back";
      case "detector":
        return "↑↓ move · Enter edit/open · d delete · s save · Esc back";
      case "os":
        return "↑↓ move · Space/Enter toggle · s save · Esc back";
      case "model":
        return "↑↓ move · Enter edit/cycle · c clear model · s save · Esc back";
      case "semantic":
        return "↑↓ move · Enter edit/open · c clear provider · s save · Esc back";
    }
  }

  private contentHeight(page: ConfigPage): number {
    if (page.kind !== "root") return this.visibleRows;
    const tabLayouts = ROOT_GROUP_TABS.slice(1).map((_, offset) =>
      this.buildLayout({ kind: "root", tab: offset + 1, cursor: -1, scroll: 0 }),
    );
    return fixedContentHeight(tabLayouts, { maxRows: this.visibleRows });
  }
}
