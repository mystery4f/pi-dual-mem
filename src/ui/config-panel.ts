/**
 * Interactive editor for the global user config file. It runs in the editor
 * slot through `ctx.ui.custom()` (no overlay), edits a draft and writes only
 * on explicit save. Lists, maps and nested objects use small subpages so every
 * user setting can be changed without hand-editing JSON.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
  CONFIG_FIELDS,
  type ConfigFieldDefinition,
  type ConfigFieldValidator,
  type ConfigPanelKind,
  type ConfigPanelPage,
  PANEL_INTEGER_ERROR,
  parsePositiveInteger,
  validateDomainName,
  validateHostname,
  validateNonEmpty,
} from "../config-catalog.js";
import { DETECTOR_OS_VALUES, type DetectorOs } from "../domain-detector.js";
import type { MemoryResult } from "../store.js";
import {
  addDetector as appendDetector,
  addListItem as appendListItem,
  addMapEntry as appendMapEntry,
  cycleDreamThinking,
  deletePath,
  detectorEntries,
  detectorHostnames,
  detectorOs,
  detectorRule,
  displayScalar,
  dreamModel,
  getPath,
  isRecord,
  listItems,
  listRaw,
  mapEntries,
  deleteDetector as removeDetector,
  deleteListItem as removeListItem,
  deleteMapEntry as removeMapEntry,
  renameMapEntry as renameDocumentMapEntry,
  semanticProvider,
  setModelField,
  setPath,
  setSemanticCommand,
  setDetectorField as updateDetectorField,
  toggleDetectorOs as updateDetectorOs,
  setListItem as updateListItem,
  setMapEntryValue as updateMapEntryValue,
} from "./config-document.js";
import {
  assembleSections,
  clipWidth,
  fixedContentHeight,
  type LineBlock,
  padToHeight,
  padToWidth,
} from "./layout.js";

export interface ConfigPanelKeybindings {
  matches(data: string, binding: string): boolean;
}

export interface ConfigPanelSaveResult {
  readonly changed: boolean;
  readonly backupPath?: string;
}

export interface ConfigPanelResult {
  readonly saved: boolean;
  readonly changed: boolean;
  readonly discarded: boolean;
  readonly backupPath?: string;
}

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

type RootPageKind = ConfigPanelPage;

type RootFieldKind = ConfigPanelKind;

interface RootField {
  readonly group: string;
  readonly path: string;
  readonly label: string;
  readonly kind: RootFieldKind;
  readonly options?: readonly string[];
  readonly optional?: boolean;
  readonly fallback?: unknown;
  readonly page?: RootPageKind;
  readonly validate?: ConfigFieldValidator;
}

function panelKindFor(field: ConfigFieldDefinition): RootFieldKind {
  if (field.panelKind !== undefined) return field.panelKind;
  switch (field.kind) {
    case "string":
      return "text";
    case "integer":
      return "integer";
    case "boolean":
      return "boolean";
    case "enum":
      return "enum";
    default:
      return "open";
  }
}

function buildRootFields(): readonly RootField[] {
  return CONFIG_FIELDS.filter((field) => field.panelOrder !== undefined)
    .sort((left, right) => (left.panelOrder ?? 0) - (right.panelOrder ?? 0))
    .map((field) => {
      const kind = panelKindFor(field);
      const options =
        kind === "optional-enum" ? ["unset", ...(field.enumValues ?? [])] : field.enumValues;
      return {
        group: field.group,
        path: field.path,
        label: field.label,
        kind,
        ...(options === undefined ? {} : { options }),
        ...(field.optional === true ? { optional: true } : {}),
        ...(kind === "enum" && field.defaultValue !== undefined
          ? { fallback: field.defaultValue }
          : {}),
        ...(field.page === undefined ? {} : { page: field.page }),
        ...(field.validate === undefined ? {} : { validate: field.validate }),
      };
    });
}

const ROOT_FIELDS: readonly RootField[] = buildRootFields();
const ALL_GROUP = "All";
const ROOT_GROUP_TABS: readonly string[] = [
  ALL_GROUP,
  ...new Set(ROOT_FIELDS.map((field) => field.group)),
];

type ListItemKind = "domain" | "hostname" | "arg";
type MapKind = "definitions" | "aliases";

type Page =
  | { kind: "root"; tab: number; cursor: number; scroll: number }
  | {
      kind: "list";
      path: string;
      title: string;
      itemKind: ListItemKind;
      removeWhenEmpty: boolean;
      cursor: number;
      scroll: number;
    }
  | { kind: "map"; path: string; title: string; mapKind: MapKind; cursor: number; scroll: number }
  | { kind: "detectors"; cursor: number; scroll: number }
  | { kind: "detector"; name: string; cursor: number; scroll: number }
  | { kind: "os"; name: string; cursor: number; scroll: number }
  | { kind: "model"; cursor: number; scroll: number }
  | { kind: "semantic"; cursor: number; scroll: number };

interface EditState {
  readonly title: string;
  buffer: string;
  readonly commit: (value: string) => string | undefined;
}

interface PanelStatus {
  readonly text: string;
  readonly tone: "info" | "success" | "error";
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
  readonly page: Page;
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
  status: PanelStatus | undefined,
  contentWidth: number,
): LineBlock {
  if (status === undefined) return [];
  const color = status.tone === "error" ? "error" : status.tone === "success" ? "success" : "muted";
  const statusLines = wrapTextWithAnsi(theme.fg(color, status.text), contentWidth).slice(0, 4);
  return statusLines.flatMap((line) => configRowLines(theme, line, contentWidth));
}

interface ConfigFooterState {
  readonly theme: Theme;
  readonly edit: EditState | undefined;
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
  private readonly keybindings: ConfigPanelKeybindings;
  private readonly visibleRows: number;
  private readonly rootPage: Extract<Page, { kind: "root" }> = {
    kind: "root",
    tab: 0,
    cursor: 0,
    scroll: 0,
  };
  private readonly pages: Page[] = [this.rootPage];
  private edit?: EditState;
  private status?: PanelStatus;
  private savedJson: string;
  private savedOnce = false;
  private lastChanged = false;
  private lastBackupPath?: string;
  private saveInFlight = false;
  private discardArmed = false;
  private finished = false;

  constructor(options: ConfigPanelOptions) {
    this.options = options;
    this.document = options.document;
    this.theme = options.theme;
    this.keybindings = options.keybindings;
    this.visibleRows = Math.max(1, Math.floor(options.visibleRows ?? 12));
    this.savedJson = JSON.stringify(this.document);
  }

  get isFinished(): boolean {
    return this.finished;
  }

  get dirty(): boolean {
    return JSON.stringify(this.document) !== this.savedJson;
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (this.finished || this.saveInFlight) return;
    if (this.edit !== undefined) {
      this.handleEditInput(data);
      return;
    }
    if (this.isCancel(data)) {
      this.handleCancel();
      return;
    }
    this.discardArmed = false;
    if (this.handleRootTabInput(data)) return;
    if (data === "s" || data === "S") {
      void this.save();
      return;
    }
    if (this.isUp(data)) {
      this.moveCursor(-1);
      return;
    }
    if (this.isDown(data)) {
      this.moveCursor(1);
      return;
    }
    this.handlePageInput(this.currentPage(), data);
  }

  render(width: number): readonly string[] {
    const safeWidth = Math.max(24, Math.floor(width));
    const contentWidth = Math.max(1, safeWidth - 4);
    const page = this.currentPage();
    const layout = this.buildLayout(page);
    const contentHeight = this.contentHeight(page);
    this.ensureVisible(page, layout, contentHeight);

    const header = buildConfigHeader(this.theme, this.titleText(), safeWidth);
    const tabs =
      page.kind === "root"
        ? buildConfigTabs(this.theme, this.activeRootTab(page), contentWidth)
        : undefined;
    const body = buildConfigBody({
      theme: this.theme,
      page,
      layout,
      scroll: page.scroll,
      contentHeight,
      contentWidth,
    });
    const status = buildConfigStatus(this.theme, this.status, contentWidth);
    const footer = buildConfigFooter({
      theme: this.theme,
      edit: this.edit,
      contentWidth,
      safeWidth,
      hintText: this.footerHint(page),
    });
    return assembleSections({ header, tabs, body, status, footer });
  }

  private isUp(data: string): boolean {
    return data === "\x1b[A" || this.keybindings.matches(data, "tui.select.up");
  }

  private isDown(data: string): boolean {
    return data === "\x1b[B" || this.keybindings.matches(data, "tui.select.down");
  }

  private isConfirm(data: string): boolean {
    return data === "\r" || data === "\n" || this.keybindings.matches(data, "tui.select.confirm");
  }

  private isCancel(data: string): boolean {
    return (
      data === "\x1b" || data === "\x03" || this.keybindings.matches(data, "tui.select.cancel")
    );
  }
  private activeRootTab(page: Extract<Page, { kind: "root" }>): string {
    return ROOT_GROUP_TABS[page.tab] ?? ROOT_GROUP_TABS[0] ?? ALL_GROUP;
  }

  private rootFields(page: Extract<Page, { kind: "root" }>): readonly RootField[] {
    const active = this.activeRootTab(page);
    return active === ALL_GROUP
      ? ROOT_FIELDS
      : ROOT_FIELDS.filter((field) => field.group === active);
  }

  private handleRootTabInput(data: string): boolean {
    const page = this.currentPage();
    if (page.kind !== "root") return false;
    if (data === "\x1b[Z") {
      this.switchRootTab(-1);
      return true;
    }
    if (data === "\t" || this.keybindings.matches(data, "tui.input.tab")) {
      this.switchRootTab(1);
      return true;
    }
    return false;
  }

  private switchRootTab(delta: number): void {
    const page = this.rootPage;
    if (ROOT_GROUP_TABS.length <= 1) return;
    page.tab = (page.tab + delta + ROOT_GROUP_TABS.length) % ROOT_GROUP_TABS.length;
    page.cursor = 0;
    page.scroll = 0;
    this.status = undefined;
    this.requestRender();
  }

  private currentPage(): Page {
    return this.pages.at(-1) ?? this.rootPage;
  }

  private setStatus(text: string | undefined, tone: PanelStatus["tone"] = "info"): void {
    this.status = text === undefined ? undefined : { text, tone };
  }

  private handleEditInput(data: string): void {
    const edit = this.edit;
    if (edit === undefined) return;
    if (this.isCancel(data)) {
      this.edit = undefined;
      this.status = undefined;
      this.requestRender();
      return;
    }
    if (this.isConfirm(data)) {
      this.confirmEdit();
      return;
    }
    if (data === "\x15") {
      edit.buffer = "";
      this.requestRender();
      return;
    }
    if (data === "\x7f" || data === "\b") {
      edit.buffer = Array.from(edit.buffer).slice(0, -1).join("");
      this.requestRender();
      return;
    }
    if (data.startsWith("\x1b")) return;
    const cleaned = Array.from(data)
      .filter((char) => {
        const code = char.codePointAt(0) ?? 0;
        return code >= 32 && code !== 127;
      })
      .join("");
    if (cleaned === "") return;
    edit.buffer += cleaned;
    this.requestRender();
  }

  private confirmEdit(): void {
    const edit = this.edit;
    if (edit === undefined) return;
    this.edit = undefined;
    const error = edit.commit(edit.buffer.trim());
    if (error !== undefined) {
      this.edit = edit;
      this.setStatus(error, "error");
      this.requestRender();
      return;
    }
    if (this.edit === undefined) this.setStatus(undefined);
    this.requestRender();
  }

  private startEdit(
    title: string,
    initial: string,
    commit: (value: string) => string | undefined,
  ): void {
    this.edit = { title, buffer: initial, commit };
    this.status = undefined;
    this.requestRender();
  }

  private requestRender(): void {
    this.options.requestRender?.();
  }

  private handleCancel(): void {
    if (this.pages.length > 1) {
      this.pages.pop();
      this.status = undefined;
      this.requestRender();
      return;
    }
    if (this.dirty && !this.discardArmed) {
      this.discardArmed = true;
      this.setStatus("Unsaved changes: press Esc again to discard, or s to save.", "info");
      this.requestRender();
      return;
    }
    this.finish();
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.options.done({
      saved: this.savedOnce,
      changed: this.lastChanged,
      discarded: this.dirty,
      ...(this.lastBackupPath === undefined ? {} : { backupPath: this.lastBackupPath }),
    });
  }

  private async save(): Promise<void> {
    if (this.saveInFlight) return;
    const snapshot = JSON.stringify(this.document);
    this.saveInFlight = true;
    this.setStatus("Saving…", "info");
    this.requestRender();
    let result: MemoryResult<ConfigPanelSaveResult>;
    try {
      result = await this.options.save(this.document);
    } catch (error) {
      result = {
        ok: false,
        code: "E_MEMORY_UNAVAILABLE",
        message: `Could not save config: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    this.saveInFlight = false;
    if (result.ok) {
      this.savedOnce = true;
      this.lastChanged = result.value.changed;
      this.lastBackupPath = result.value.backupPath;
      this.savedJson = snapshot;
      this.setStatus(
        result.value.changed
          ? result.value.backupPath === undefined
            ? "Saved."
            : `Saved. Backup: ${result.value.backupPath}`
          : "No changes to save.",
        "success",
      );
    } else {
      this.setStatus(result.message, "error");
    }
    this.requestRender();
  }

  private moveCursor(delta: number): void {
    const page = this.currentPage();
    const count = this.pageRowCount(page);
    if (count <= 0) return;
    const next = Math.max(0, Math.min(count - 1, page.cursor + delta));
    if (next !== page.cursor) {
      page.cursor = next;
      this.status = undefined;
    }
    this.requestRender();
  }

  private pageRowCount(page: Page): number {
    switch (page.kind) {
      case "root":
        return this.rootFields(page).length;
      case "list":
        return listRaw(this.document, page.path).length;
      case "map":
        return mapEntries(this.document, page.path).length;
      case "detectors":
        return detectorEntries(this.document).length;
      case "detector":
        return 3;
      case "os":
        return DETECTOR_OS_VALUES.length;
      case "model":
        return 3;
      case "semantic":
        return 2;
    }
  }

  private clampCursor(page: Page): void {
    const count = this.pageRowCount(page);
    page.cursor = count <= 0 ? 0 : Math.max(0, Math.min(count - 1, page.cursor));
  }

  private handlePageInput(page: Page, data: string): void {
    const confirm = this.isConfirm(data);
    const space = data === " ";
    switch (page.kind) {
      case "root": {
        const field = this.rootFields(page)[page.cursor];
        if (field === undefined) return;
        if (field.kind === "boolean") {
          if (confirm || space) this.toggleRootBoolean(field);
          return;
        }
        if (field.kind === "enum" || field.kind === "optional-enum") {
          if (confirm || space) this.cycleRootEnum(field);
          return;
        }
        if (field.kind === "open") {
          if (confirm) this.openRootPage(field);
          return;
        }
        if (confirm) this.editRootLeaf(field);
        return;
      }
      case "list": {
        const items = listRaw(this.document, page.path);
        if (data === "a" || data === "A") {
          this.addListItem(page);
          return;
        }
        if ((data === "d" || data === "D") && items.length > 0) {
          this.deleteListItem(page, page.cursor);
          return;
        }
        if (confirm && items.length > 0) {
          this.editListItem(page, page.cursor);
        }
        return;
      }
      case "map": {
        const entries = mapEntries(this.document, page.path);
        if (data === "a" || data === "A") {
          this.addMapEntry(page);
          return;
        }
        if ((data === "d" || data === "D") && entries.length > 0) {
          this.deleteMapEntry(page, page.cursor);
          return;
        }
        if ((data === "k" || data === "K") && entries.length > 0) {
          this.renameMapEntry(page, page.cursor);
          return;
        }
        if (confirm && entries.length > 0) {
          this.editMapValue(page, page.cursor);
        }
        return;
      }
      case "detectors": {
        const entries = detectorEntries(this.document);
        if (data === "a" || data === "A") {
          this.addDetector();
          return;
        }
        if ((data === "d" || data === "D") && entries.length > 0) {
          this.deleteDetector(page, page.cursor);
          return;
        }
        if (confirm && entries.length > 0) {
          const entry = entries[page.cursor];
          if (entry !== undefined)
            this.push({ kind: "detector", name: entry[0], cursor: 0, scroll: 0 });
        }
        return;
      }
      case "detector": {
        if (data === "d" || data === "D") {
          this.deleteCurrentDetector(page);
          return;
        }
        if (!confirm) return;
        if (page.cursor === 0) {
          this.editDetectorDescription(page);
        } else if (page.cursor === 1) {
          this.push({ kind: "os", name: page.name, cursor: 0, scroll: 0 });
        } else if (page.cursor === 2) {
          this.push({
            kind: "list",
            path: `domains.detectors.${page.name}.hostname`,
            title: `Hostnames — ${page.name}`,
            itemKind: "hostname",
            removeWhenEmpty: true,
            cursor: 0,
            scroll: 0,
          });
        }
        return;
      }
      case "os": {
        if (!confirm && !space) return;
        const os = DETECTOR_OS_VALUES[page.cursor];
        if (os !== undefined) this.toggleDetectorOs(page.name, os);
        return;
      }
      case "model": {
        if (data === "c" || data === "C") {
          setPath(this.document, "dream.model", null);
          this.setStatus("Cleared dream.model (draft).", "info");
          this.requestRender();
          return;
        }
        if (!confirm && !space) return;
        if (page.cursor === 0) this.editModelField("provider", "Provider");
        else if (page.cursor === 1) this.editModelField("id", "Model ID");
        else if (page.cursor === 2) this.cycleThinking();
        return;
      }
      case "semantic": {
        if (data === "c" || data === "C") {
          setPath(this.document, "semantic.provider", null);
          this.setStatus("Cleared semantic.provider (draft).", "info");
          this.requestRender();
          return;
        }
        if (!confirm) return;
        if (page.cursor === 0) this.editSemanticCommand();
        else if (page.cursor === 1) {
          this.push({
            kind: "list",
            path: "semantic.provider.args",
            title: "Semantic provider args",
            itemKind: "arg",
            removeWhenEmpty: true,
            cursor: 0,
            scroll: 0,
          });
        }
        return;
      }
    }
  }

  private push(page: Page): void {
    this.pages.push(page);
    this.status = undefined;
    this.requestRender();
  }

  private toggleRootBoolean(field: RootField): void {
    const raw = getPath(this.document, field.path);
    const fallback = typeof field.fallback === "boolean" ? field.fallback : false;
    const current = typeof raw === "boolean" ? raw : fallback;
    setPath(this.document, field.path, !current);
    this.status = undefined;
    this.requestRender();
  }

  private cycleRootEnum(field: RootField): void {
    const options = field.options ?? [];
    if (options.length === 0) return;
    const raw = getPath(this.document, field.path);
    const first = options[0];
    if (first === undefined) return;
    const current =
      typeof raw === "string" && options.includes(raw)
        ? raw
        : field.kind === "optional-enum"
          ? "unset"
          : typeof field.fallback === "string" && options.includes(field.fallback)
            ? field.fallback
            : first;
    const next = options[(options.indexOf(current) + 1) % options.length] ?? first;
    if (next === "unset") deletePath(this.document, field.path);
    else setPath(this.document, field.path, next);
    this.status = undefined;
    this.requestRender();
  }

  private editRootLeaf(field: RootField): void {
    const raw = getPath(this.document, field.path);
    const initial =
      typeof raw === "string"
        ? raw
        : typeof raw === "number"
          ? String(raw)
          : raw === undefined && field.fallback !== undefined
            ? String(field.fallback)
            : "";
    this.startEdit(field.label, initial, (value) => {
      if (field.kind === "integer") {
        const parsed = parsePositiveInteger(value);
        if (parsed === undefined) return field.validate?.(value) ?? PANEL_INTEGER_ERROR;
        setPath(this.document, field.path, parsed);
        return undefined;
      }
      if (field.optional === true && value === "") {
        deletePath(this.document, field.path);
        return undefined;
      }
      const error =
        field.validate?.(value) ?? (value === "" ? "Value cannot be empty." : undefined);
      if (error !== undefined) return error;
      setPath(this.document, field.path, value);
      return undefined;
    });
  }

  private openRootPage(field: RootField): void {
    switch (field.page) {
      case "defaults":
        this.pushList("domains.defaults", "Default domains", "domain", false);
        return;
      case "active":
        this.pushList("domains.active", "Active domains", "domain", false);
        return;
      case "definitions":
        this.push({
          kind: "map",
          path: "domains.definitions",
          title: "Domain definitions",
          mapKind: "definitions",
          cursor: 0,
          scroll: 0,
        });
        this.status = undefined;
        this.requestRender();
        return;
      case "aliases":
        this.push({
          kind: "map",
          path: "project.aliases",
          title: "Project aliases",
          mapKind: "aliases",
          cursor: 0,
          scroll: 0,
        });
        this.status = undefined;
        this.requestRender();
        return;
      case "detectors":
        this.push({ kind: "detectors", cursor: 0, scroll: 0 });
        return;
      case "model":
        this.push({ kind: "model", cursor: 0, scroll: 0 });
        return;
      case "semantic":
        this.push({ kind: "semantic", cursor: 0, scroll: 0 });
        return;
      default:
        return;
    }
  }

  private pushList(
    path: string,
    title: string,
    itemKind: ListItemKind,
    removeWhenEmpty: boolean,
  ): void {
    this.push({ kind: "list", path, title, itemKind, removeWhenEmpty, cursor: 0, scroll: 0 });
  }

  private validateListItem(kind: ListItemKind, value: string): string | undefined {
    if (kind === "domain") return validateDomainName(value);
    if (kind === "hostname") return validateHostname(value);
    return validateNonEmpty(value);
  }

  private addListItem(page: Extract<Page, { kind: "list" }>): void {
    this.startEdit(`${page.title} — new item`, "", (value) => {
      const error = this.validateListItem(page.itemKind, value);
      if (error !== undefined) return error;
      appendListItem(this.document, page.path, value, page.removeWhenEmpty);
      this.clampCursor(page);
      return undefined;
    });
  }

  private editListItem(page: Extract<Page, { kind: "list" }>, index: number): void {
    const items = listRaw(this.document, page.path);
    const current = items[index];
    if (current === undefined && index >= items.length) return;
    const initial = typeof current === "string" ? current : displayScalar(current);
    this.startEdit(`${page.title} — item ${index + 1}`, initial, (value) => {
      const error = this.validateListItem(page.itemKind, value);
      if (error !== undefined) return error;
      updateListItem(this.document, page.path, index, value, page.removeWhenEmpty);
      return undefined;
    });
  }

  private deleteListItem(page: Extract<Page, { kind: "list" }>, index: number): void {
    const items = listRaw(this.document, page.path);
    if (index < 0 || index >= items.length) return;
    removeListItem(this.document, page.path, index, page.removeWhenEmpty);
    this.clampCursor(page);
    this.setStatus("Removed item (draft).", "info");
    this.requestRender();
  }

  private validateMapKey(kind: MapKind, value: string): string | undefined {
    if (value === "") return "Key cannot be empty.";
    if (kind === "definitions") return validateDomainName(value);
    return undefined;
  }

  private validateMapValue(_kind: MapKind, value: string): string | undefined {
    return validateNonEmpty(value);
  }

  private addMapEntry(page: Extract<Page, { kind: "map" }>): void {
    this.startEdit("New key", "", (key) => {
      const keyError = this.validateMapKey(page.mapKind, key);
      if (keyError !== undefined) return keyError;
      if (mapEntries(this.document, page.path).some(([existing]) => existing === key))
        return "Key already exists.";
      this.startEdit(`Value for ${key}`, "", (value) => {
        const valueError = this.validateMapValue(page.mapKind, value);
        if (valueError !== undefined) return valueError;
        appendMapEntry(this.document, page.path, key, value);
        this.clampCursor(page);
        return undefined;
      });
      return undefined;
    });
  }

  private editMapValue(page: Extract<Page, { kind: "map" }>, index: number): void {
    const entries = mapEntries(this.document, page.path);
    const entry = entries[index];
    if (entry === undefined) return;
    const [key, current] = entry;
    const initial = typeof current === "string" ? current : displayScalar(current);
    this.startEdit(`Value for ${key}`, initial, (value) => {
      const error = this.validateMapValue(page.mapKind, value);
      if (error !== undefined) return error;
      updateMapEntryValue(this.document, page.path, index, value);
      return undefined;
    });
  }

  private renameMapEntry(page: Extract<Page, { kind: "map" }>, index: number): void {
    const entries = mapEntries(this.document, page.path);
    const entry = entries[index];
    if (entry === undefined) return;
    const [oldKey] = entry;
    this.startEdit("Rename key", oldKey, (newKey) => {
      const keyError = this.validateMapKey(page.mapKind, newKey);
      if (keyError !== undefined) return keyError;
      if (newKey === oldKey) return undefined;
      if (mapEntries(this.document, page.path).some(([existing]) => existing === newKey))
        return "Key already exists.";
      renameDocumentMapEntry(this.document, page.path, index, newKey);
      return undefined;
    });
  }

  private deleteMapEntry(page: Extract<Page, { kind: "map" }>, index: number): void {
    const entries = mapEntries(this.document, page.path);
    if (index < 0 || index >= entries.length) return;
    removeMapEntry(this.document, page.path, index);
    this.clampCursor(page);
    this.setStatus("Removed entry (draft).", "info");
    this.requestRender();
  }

  private addDetector(): void {
    this.startEdit("New detector name", "", (name) => {
      const error = validateDomainName(name);
      if (error !== undefined) return error;
      const entries = detectorEntries(this.document);
      if (entries.some(([existing]) => existing === name)) return "Detector already exists.";
      appendDetector(this.document, name);
      this.pages.push({ kind: "detector", name, cursor: 0, scroll: 0 });
      return undefined;
    });
  }

  private deleteDetector(page: Extract<Page, { kind: "detectors" }>, index: number): void {
    const entries = detectorEntries(this.document);
    if (index < 0 || index >= entries.length) return;
    const name = entries[index]?.[0];
    if (name !== undefined) removeDetector(this.document, name);
    this.clampCursor(page);
    this.setStatus("Removed detector (draft).", "info");
    this.requestRender();
  }

  private deleteCurrentDetector(page: Extract<Page, { kind: "detector" }>): void {
    removeDetector(this.document, page.name);
    this.pages.pop();
    const parent = this.currentPage();
    this.clampCursor(parent);
    this.setStatus(`Removed detector "${page.name}" (draft).`, "info");
    this.requestRender();
  }

  private editDetectorDescription(page: Extract<Page, { kind: "detector" }>): void {
    const raw = detectorRule(this.document, page.name).description;
    this.startEdit("Detector description", typeof raw === "string" ? raw : "", (value) => {
      const error = validateNonEmpty(value);
      if (error !== undefined) return error;
      updateDetectorField(this.document, page.name, "description", value);
      return undefined;
    });
  }

  private toggleDetectorOs(name: string, os: DetectorOs): void {
    updateDetectorOs(this.document, name, os);
    this.status = undefined;
    this.requestRender();
  }

  private editModelField(key: "provider" | "id", title: string): void {
    const current = dreamModel(this.document);
    const raw = current?.[key];
    this.startEdit(title, typeof raw === "string" ? raw : "", (value) => {
      const error = validateNonEmpty(value);
      if (error !== undefined) return error;
      setModelField(this.document, key, value);
      return undefined;
    });
  }

  private cycleThinking(): void {
    if (!cycleDreamThinking(this.document)) {
      this.setStatus("Set a provider and model ID before choosing thinking.", "info");
      this.requestRender();
      return;
    }
    this.status = undefined;
    this.requestRender();
  }

  private editSemanticCommand(): void {
    const raw = semanticProvider(this.document)?.command;
    this.startEdit("Semantic provider command", typeof raw === "string" ? raw : "", (value) => {
      const error = validateNonEmpty(value);
      if (error !== undefined) return error;
      setSemanticCommand(this.document, value);
      return undefined;
    });
  }

  private buildLayout(page: Page): LayoutLine[] {
    switch (page.kind) {
      case "root": {
        const lines: LayoutLine[] = [{ text: this.theme.fg("muted", this.options.configPath) }];
        let lastGroup = "";
        this.rootFields(page).forEach((field, index) => {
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

  private openSummary(page: RootPageKind | undefined): string {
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

  private titleText(): string {
    const page = this.currentPage();
    const dirty = this.dirty ? " (unsaved)" : "";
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

  private footerHint(page: Page): string {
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

  private contentHeight(page: Page): number {
    if (page.kind !== "root") return this.visibleRows;
    const tabLayouts = ROOT_GROUP_TABS.slice(1).map((_, offset) =>
      this.buildLayout({ kind: "root", tab: offset + 1, cursor: -1, scroll: 0 }),
    );
    return fixedContentHeight(tabLayouts, { maxRows: this.visibleRows });
  }

  private ensureVisible(page: Page, layout: readonly LayoutLine[], visibleRows: number): void {
    const selected = layout.findIndex(
      (entry) => entry.row !== undefined && entry.row === page.cursor,
    );
    if (selected >= 0) {
      if (selected < page.scroll) page.scroll = selected;
      else if (selected >= page.scroll + visibleRows) page.scroll = selected - visibleRows + 1;
    }
    const maxScroll = Math.max(0, layout.length - visibleRows);
    if (page.scroll > maxScroll) page.scroll = maxScroll;
    if (page.scroll < 0) page.scroll = 0;
  }
}
