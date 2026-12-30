/**
 * Pi-style read-only transcript renderer for dream-view. Renders structured
 * durable model messages (prompt input, dream-model turns, thinking, tool
 * actions and separate tool results, runtime records) with pi-tui's Markdown
 * and the active theme, and splits <memory-data> payloads out of prompts as
 * dimmed quoted data. Only messages touched by the viewport are laid out, and
 * their rendered lines are cached, so a large durable transcript stays fast
 * to open and scroll.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { homedir } from "node:os";
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  type DefaultTextStyle,
  Markdown,
  type MarkdownTheme,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { DreamViewBlock, DreamViewMessage, DreamViewProjectData } from "../dream-view.js";

/** Number of tool output lines shown before the expand hint (pi's fallback). */
export const TRANSCRIPT_PREVIEW_LINES = 3;
/** Character budget for collapsed tool call arguments (pi's fallback). */
export const TRANSCRIPT_COLLAPSED_ARGS_CHARS = 100;
/** Long message text above these bounds renders a short preview by default. */
const TEXT_COLLAPSE_LINES = 14;
const TEXT_COLLAPSE_CHARS = 3000;
const TEXT_PREVIEW_LINES = 8;
const TEXT_PREVIEW_CHARS = 2000;
const MAX_CACHE_ENTRIES = 1024;
const HIDDEN_THINKING_LABEL = "Thinking...";

export type TranscriptUnitKind =
  | "header"
  | "user"
  | "assistant"
  | "system"
  | "toolResult"
  | "message"
  | "reset"
  | "data";

export interface TranscriptUnit {
  readonly kind: TranscriptUnitKind;
  readonly entryId: string;
  readonly entryKind: string;
  readonly date?: string;
  readonly timestamp?: number;
  readonly message?: DreamViewMessage;
  readonly toolResults?: ReadonlyMap<string, DreamViewMessage>;
  readonly text?: string;
  readonly head?: number;
  /** Order inside the owning entry when it carries several messages. */
  readonly messageIndex?: number;
}

export interface TranscriptModel {
  readonly units: readonly TranscriptUnit[];
  readonly entryCount: number;
}

export interface TranscriptStyleOptions {
  /** Expand thinking blocks instead of showing the collapsed label. */
  readonly showThinking: boolean;
  /** Expand long message bodies, tool call arguments and full tool output. */
  readonly expanded: boolean;
  /** Show durable entry id, kind and date above each message. */
  readonly showInfo: boolean;
}

export const DEFAULT_TRANSCRIPT_STYLE: TranscriptStyleOptions = {
  showThinking: false,
  expanded: false,
  showInfo: false,
};

type DreamPromptDataTag = "memory-data" | "run-header";

interface SplitDreamPrompt {
  readonly instructions: string;
  readonly data?: string;
  readonly dataTag?: DreamPromptDataTag;
}

const MEMORY_DATA_OPEN = "<memory-data>";
const MEMORY_DATA_CLOSE = "</memory-data>";
const RUN_HEADER_OPEN = "<run-header>";
const RUN_HEADER_CLOSE = "</run-header>";
const ROUND_REQUEST_OPEN = "<round-request>";
const ROUND_REQUEST_CLOSE = "</round-request>";

/**
 * Split a dream prompt into the model instructions and the quoted prompt data
 * block (<memory-data> in legacy transcripts, <run-header> in run-header
 * rounds), so the transcript never presents captured project conversations,
 * project metadata or memory entries as messages authored by the dream model.
 */
export function splitDreamPrompt(text: string): SplitDreamPrompt {
  let searchFrom = 0;
  if (text.startsWith(ROUND_REQUEST_OPEN)) {
    const requestClose = text.indexOf(ROUND_REQUEST_CLOSE);
    if (requestClose >= 0) searchFrom = requestClose + ROUND_REQUEST_CLOSE.length;
  }
  const extract = (
    open: string,
    closeTag: string,
    tag: DreamPromptDataTag,
  ): SplitDreamPrompt | undefined => {
    const start = text.indexOf(open, searchFrom);
    if (start < 0) return undefined;
    const dataStart = start + open.length;
    const close = text.indexOf(closeTag, dataStart);
    const dataEnd = close < 0 ? text.length : close;
    const before = text.slice(0, start).trimEnd();
    const after = close < 0 ? "" : text.slice(close + closeTag.length).trim();
    const instructions = before === "" ? after : after === "" ? before : `${before}\n\n${after}`;
    return { instructions, data: text.slice(dataStart, dataEnd).trim(), dataTag: tag };
  };
  const memoryData = extract(MEMORY_DATA_OPEN, MEMORY_DATA_CLOSE, "memory-data");
  if (memoryData !== undefined) return memoryData;
  return extract(RUN_HEADER_OPEN, RUN_HEADER_CLOSE, "run-header") ?? { instructions: text };
}

export interface TranscriptPosition {
  /** Raw unit index inside the model (0-based). */
  readonly unit: number;
  /** 1-based message index, or 0 while on the session header. */
  readonly message: number;
  /** Number of message units (the session header is not counted). */
  readonly messageCount: number;
  readonly entryId?: string;
  readonly entryKind?: string;
}

export interface TranscriptViewOptions {
  readonly theme: Theme;
  readonly style?: Partial<TranscriptStyleOptions>;
  readonly headerLines?: readonly string[];
}

function isToolResultMessage(message: DreamViewMessage): boolean {
  return (
    message.role === "toolResult" ||
    message.role === "tool" ||
    (message.toolCallId !== undefined && message.role !== "assistant")
  );
}

function hasRenderableBlocks(message: DreamViewMessage): boolean {
  return message.blocks.some((block) => {
    if (block.type === "text") return block.text.trim() !== "";
    if (block.type === "thinking") return block.thinking.trim() !== "";
    return true;
  });
}

/**
 * Project durable dream entries into ordered transcript units. Tool results
 * are attached to the assistant tool call carrying the same id, standalone
 * results stay at their chronological position, and empty system/helper
 * records are skipped (matching the native pi transcript).
 */
export function buildTranscriptModel(
  data: DreamViewProjectData,
  headerLines: readonly string[] = [],
): TranscriptModel {
  const units: TranscriptUnit[] = [];
  if (headerLines.length > 0) {
    units.push({
      kind: "header",
      entryId: "session",
      entryKind: "session",
      text: headerLines.join("\n"),
    });
  }

  const toolResults = new Map<string, DreamViewMessage>();
  const callIds = new Set<string>();
  for (const entry of data.entries) {
    for (const message of entry.messages) {
      if (isToolResultMessage(message)) {
        const id = message.toolCallId;
        if (id !== undefined && !toolResults.has(id)) toolResults.set(id, message);
        continue;
      }
      if (message.role !== "assistant") continue;
      for (const block of message.blocks) {
        if (block.type === "toolCall" && block.id !== undefined) callIds.add(block.id);
      }
    }
  }

  for (const entry of data.entries) {
    const base = {
      entryId: entry.id,
      entryKind: entry.kind,
      ...(entry.date === undefined ? {} : { date: entry.date }),
      ...(entry.timestamp === undefined ? {} : { timestamp: entry.timestamp }),
    };
    let rendered = false;
    let messageIndex = 0;
    for (const message of entry.messages) {
      const index = messageIndex;
      messageIndex += 1;
      if (isToolResultMessage(message)) {
        const id = message.toolCallId;
        if (id !== undefined && callIds.has(id)) continue;
        units.push({ ...base, kind: "toolResult", message, messageIndex: index });
        rendered = true;
        continue;
      }
      if (message.role === "user") {
        if (!hasRenderableBlocks(message)) continue;
        units.push({ ...base, kind: "user", message, messageIndex: index });
        rendered = true;
        continue;
      }
      if (message.role === "assistant") {
        const hasToolCall = message.blocks.some((block) => block.type === "toolCall");
        if (!hasRenderableBlocks(message) && !hasToolCall && message.stopReason === undefined) {
          continue;
        }
        const attached = new Map<string, DreamViewMessage>();
        for (const block of message.blocks) {
          if (block.type !== "toolCall" || block.id === undefined) continue;
          const result = toolResults.get(block.id);
          if (result !== undefined) attached.set(block.id, result);
        }
        units.push({
          ...base,
          kind: "assistant",
          message,
          messageIndex: index,
          ...(attached.size === 0 ? {} : { toolResults: attached }),
        });
        rendered = true;
        continue;
      }
      if (message.role === "system") {
        if (!hasRenderableBlocks(message)) continue;
        units.push({ ...base, kind: "system", message, messageIndex: index });
        rendered = true;
        continue;
      }
      if (!hasRenderableBlocks(message)) continue;
      units.push({ ...base, kind: "message", message, messageIndex: index });
      rendered = true;
    }
    if (rendered) continue;
    if (entry.head !== undefined || entry.kind === "pi.reset") {
      units.push({
        ...base,
        kind: "reset",
        ...(entry.head === undefined ? {} : { head: entry.head }),
      });
      continue;
    }
    if (entry.messages.length === 0) {
      if (entry.data !== undefined) {
        units.push({ ...base, kind: "data", text: entry.data });
      } else if (entry.text !== "" && entry.text !== "(no text)") {
        units.push({ ...base, kind: "data", text: entry.text });
      }
    }
  }
  return { units, entryCount: data.entries.length };
}

function textSignature(value: string): string {
  return `${value.length}:${value.slice(0, 16)}:${value.slice(-16)}`;
}

function argsSignature(value: unknown): string {
  if (value === undefined) return "u";
  if (value === null) return "n";
  if (typeof value === "string") return `s:${value.length}`;
  if (typeof value === "object") {
    try {
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record);
      return `o:${keys
        .map((key) => {
          const field = record[key];
          return `${key}:${typeof field === "string" ? field.length : typeof field}`;
        })
        .join(",")}`;
    } catch {
      return "o";
    }
  }
  return `p:${String(value)}`;
}

function blockSignature(block: DreamViewBlock): string {
  if (block.type === "text") return `t:${textSignature(block.text)}`;
  if (block.type === "thinking") return `h:${textSignature(block.thinking)}`;
  if (block.type === "toolCall") {
    return `c:${block.id ?? ""}:${block.name}:${argsSignature(block.arguments)}`;
  }
  if (block.type === "image") return `i:${block.mimeType ?? ""}`;
  return `o:${textSignature(block.json)}`;
}

interface TextPreview {
  readonly text: string;
  readonly omitted: number;
}

function collapseText(text: string): TextPreview {
  const lines = text.split("\n");
  const tooManyLines = lines.length > TEXT_COLLAPSE_LINES;
  const tooLong = text.length > TEXT_COLLAPSE_CHARS;
  if (!tooManyLines && !tooLong) return { text, omitted: 0 };
  let preview = lines.slice(0, TEXT_PREVIEW_LINES).join("\n");
  if (preview.length > TEXT_PREVIEW_CHARS) preview = preview.slice(0, TEXT_PREVIEW_CHARS);
  if (preview === text) return { text, omitted: 0 };
  const rest = text.slice(preview.length);
  const remainder = rest.startsWith("\n") ? rest.slice(1) : rest;
  const omitted = remainder === "" ? 0 : remainder.split("\n").length;
  return omitted === 0 ? { text, omitted: 0 } : { text: preview, omitted };
}

function blockFallbackText(block: DreamViewBlock): string {
  if (block.type === "text") return block.text;
  if (block.type === "thinking") return block.thinking;
  if (block.type === "toolCall") {
    const args = argsSignature(block.arguments);
    return `[tool call: ${block.name}${args === "u" ? "" : ` (${args})`}]`;
  }
  if (block.type === "image") return `[image: ${block.mimeType ?? "unknown"}]`;
  return block.json;
}

// One terminal control sequence: CSI, OSC/DCS/SOS/PMC/APC strings, or a lone ESC.
const CONTROL_SEQUENCE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
  /\u001B(?:\[[0-?]*[ -/]*[@-~]|[PX^_][^\u0007\u001B\u009C]*(?:\u0007|\u001B\\|\u009C)|][^\u0007\u001B\u009C]*(?:\u0007|\u001B\\|\u009C))|\u009B[0-?]*[ -/]*[@-~]/g;
// C0 except tab/LF, DEL, C1, bidi controls and interlinear annotation controls.
const CONTROL_CHARACTER =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\p{Bidi_Control}\uFFF9-\uFFFB]/gu;

/** Strip terminal sequences and control characters from untrusted display text. */
function sanitizeTerminalText(text: string): string {
  return text.replace(CONTROL_SEQUENCE, "").replace(CONTROL_CHARACTER, "");
}

/** Strip terminal sequences and control characters from untrusted call arguments. */
function sanitizeCallText(text: string): string {
  return sanitizeTerminalText(text).replace(/\t/g, "   ");
}

/** A string argument as plain text, an absent one as "", anything else as invalid. */
function argText(value: unknown): string | null {
  if (typeof value === "string") return sanitizeCallText(value);
  if (value === null || value === undefined) return "";
  return null;
}

function shownArg(value: unknown): string {
  return sanitizeCallText(String(value));
}

function pairValue(value: unknown): string {
  return sanitizeCallText(JSON.stringify(value) ?? String(value));
}

/** Compact tool duration shapes: `340ms`, `1.2s`, `2m 5s`. */
export function formatToolDuration(ms: number): string | undefined {
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  if (minutes < 60) return `${minutes}m ${remainder}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function parseLineNumber(value: unknown): number | undefined {
  if (typeof value === "string" && value.trim() !== "") value = Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Count the content lines a written payload contributes (pi trims trailing blanks). */
function contentLineCount(text: string): number {
  const lines = text.split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.length;
}

/** Drop trailing blank rows so a block never ends with empty background padding. */
function trimTrailingBlankRows(lines: string[]): string[] {
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** A folded run of consecutive call-only assistant units. */
interface CallRun {
  readonly start: number;
  readonly end: number;
  readonly calls: readonly { readonly name: string }[];
}

/**
 * Virtualized, cached transcript renderer with a line cursor. Rendering only
 * measures the units until the viewport is full; scrolling lazily measures
 * the units it moves into view.
 */
export class TranscriptView {
  private model: TranscriptModel;
  private style: TranscriptStyleOptions;
  private headerLines: readonly string[] = [];
  private readonly markdownTheme: MarkdownTheme;
  private readonly cache = new Map<string, readonly string[]>();
  private readonly runByIndex = new Map<number, CallRun>();
  private cacheWidth = 0;
  private cursorUnit = 0;
  private cursorLine = 0;
  private lastWidth = 80;
  private lastHeight = 16;

  constructor(
    data: DreamViewProjectData,
    private readonly options: TranscriptViewOptions,
  ) {
    this.data = data;
    this.headerLines = options.headerLines ?? [];
    this.style = { ...DEFAULT_TRANSCRIPT_STYLE, ...options.style };
    this.model = buildTranscriptModel(data, this.headerLines);
    this.markdownTheme = this.createMarkdownTheme();
    this.prepareRuns();
  }

  get styleOptions(): TranscriptStyleOptions {
    return this.style;
  }

  get unitCount(): number {
    return this.model.units.length;
  }

  get position(): TranscriptPosition {
    const units = this.model.units;
    const messageCount = units.filter((unit) => unit.kind !== "header").length;
    if (units.length === 0) return { unit: 0, message: 0, messageCount: 0 };
    const index = Math.max(0, Math.min(units.length - 1, this.cursorUnit));
    const unit = units[index];
    if (unit === undefined) return { unit: index, message: 0, messageCount };
    let message = 0;
    if (unit.kind !== "header") {
      for (let cursor = 0; cursor <= index; cursor += 1) {
        if (units[cursor]?.kind !== "header") message += 1;
      }
    }
    return {
      unit: index,
      message,
      messageCount,
      ...(unit.kind === "header" ? {} : { entryId: unit.entryId, entryKind: unit.entryKind }),
    };
  }

  /** Replace the session header (e.g. checkpoints after a refresh). */
  setHeader(lines: readonly string[]): void {
    if (
      lines.length === this.headerLines.length &&
      lines.every((line, index) => line === this.headerLines[index])
    ) {
      return;
    }
    this.headerLines = [...lines];
    this.rebuildModel();
  }

  /** Rebuild the model from fresh data while keeping cursor and line cache. */
  update(data: DreamViewProjectData, headerLines?: readonly string[]): void {
    this.data = data;
    if (headerLines !== undefined) this.headerLines = [...headerLines];
    this.rebuildModel();
  }

  private data: DreamViewProjectData;

  private rebuildModel(): void {
    this.model = buildTranscriptModel(this.data, this.headerLines);
    this.prepareRuns();
  }

  setStyle(patch: Partial<TranscriptStyleOptions>): boolean {
    const next: TranscriptStyleOptions = { ...this.style, ...patch };
    if (
      next.showThinking === this.style.showThinking &&
      next.expanded === this.style.expanded &&
      next.showInfo === this.style.showInfo
    ) {
      return false;
    }
    this.style = next;
    this.cache.clear();
    this.prepareRuns();
    const run = this.runByIndex.get(this.cursorUnit);
    if (run !== undefined) {
      this.cursorUnit = run.start;
      this.cursorLine = 0;
    }
    return true;
  }

  invalidate(): void {
    this.cache.clear();
  }

  /** Whether a unit is only tool calls, with no text and no visible thinking. */
  private isCallOnlyUnit(unit: TranscriptUnit | undefined): boolean {
    if (unit === undefined || unit.kind !== "assistant" || unit.message === undefined) return false;
    if (unit.message.stopReason === "length") return false;
    let hasCall = false;
    for (const block of unit.message.blocks) {
      if (block.type === "toolCall") {
        hasCall = true;
        continue;
      }
      if (block.type === "text") {
        if (block.text.trim() !== "") return false;
        continue;
      }
      if (block.type === "thinking") {
        if (this.style.showThinking && block.thinking.trim() !== "") return false;
        continue;
      }
      return false;
    }
    return hasCall;
  }

  /** Precompute runs of consecutive call-only assistant units the collapsed view folds. */
  private prepareRuns(): void {
    this.runByIndex.clear();
    if (this.style.expanded) return;
    const units = this.model.units;
    let index = 0;
    while (index < units.length) {
      if (!this.isCallOnlyUnit(units[index])) {
        index += 1;
        continue;
      }
      let end = index + 1;
      while (end < units.length && this.isCallOnlyUnit(units[end])) end += 1;
      if (end - index >= 2) {
        const calls: { name: string }[] = [];
        for (let cursor = index; cursor < end; cursor += 1) {
          const message = units[cursor]?.message;
          if (message === undefined) continue;
          for (const block of message.blocks) {
            if (block.type === "toolCall") calls.push({ name: block.name });
          }
        }
        const run: CallRun = { start: index, end, calls };
        for (let cursor = index; cursor < end; cursor += 1) this.runByIndex.set(cursor, run);
      }
      index = end;
    }
  }

  render(width: number, height: number): readonly string[] {
    this.lastWidth = Math.max(1, Math.floor(width));
    this.lastHeight = Math.max(1, Math.floor(height));
    if (this.cacheWidth !== 0 && this.cacheWidth !== this.lastWidth) this.cache.clear();
    this.cacheWidth = this.lastWidth;
    this.clampCursor(this.lastWidth);
    this.settleBottom(this.lastWidth, this.lastHeight);
    return this.collect(this.lastWidth, this.lastHeight);
  }

  scrollBy(delta: number): boolean {
    if (delta === 0 || this.model.units.length === 0) return false;
    const width = this.lastWidth;
    this.clampCursor(width);
    const beforeUnit = this.cursorUnit;
    const beforeLine = this.cursorLine;
    if (delta > 0) this.moveForward(delta, width);
    else this.moveBackward(-delta, width);
    this.clampCursor(width);
    this.settleBottom(width, this.lastHeight);
    return this.cursorUnit !== beforeUnit || this.cursorLine !== beforeLine;
  }

  scrollToStart(): boolean {
    if (this.model.units.length === 0) return false;
    const changed = this.cursorUnit !== 0 || this.cursorLine !== 0;
    this.cursorUnit = 0;
    this.cursorLine = 0;
    return changed;
  }

  scrollToEnd(): boolean {
    if (this.model.units.length === 0) return false;
    const beforeUnit = this.cursorUnit;
    const beforeLine = this.cursorLine;
    this.cursorUnit = this.model.units.length;
    this.cursorLine = 0;
    this.settleBottom(this.lastWidth, this.lastHeight);
    this.clampCursor(this.lastWidth);
    return this.cursorUnit !== beforeUnit || this.cursorLine !== beforeLine;
  }

  private clampCursor(width: number): void {
    const units = this.model.units;
    if (units.length === 0) {
      this.cursorUnit = 0;
      this.cursorLine = 0;
      return;
    }
    if (this.cursorUnit < 0) {
      this.cursorUnit = 0;
      this.cursorLine = 0;
    }
    if (this.cursorUnit > units.length) this.cursorUnit = units.length;
    if (this.cursorUnit === units.length) {
      this.cursorLine = 0;
      return;
    }
    const unit = units[this.cursorUnit];
    if (unit === undefined) {
      this.cursorUnit = 0;
      this.cursorLine = 0;
      return;
    }
    const lines = this.unitLines(this.cursorUnit, width);
    if (lines.length === 0) {
      this.cursorLine = 0;
      return;
    }
    if (this.cursorLine < 0) this.cursorLine = 0;
    if (this.cursorLine >= lines.length) this.cursorLine = lines.length - 1;
  }

  private moveForward(delta: number, width: number): void {
    const units = this.model.units;
    let remaining = delta;
    while (remaining > 0 && this.cursorUnit < units.length) {
      const unit = units[this.cursorUnit];
      if (unit === undefined) break;
      const length = this.unitLines(this.cursorUnit, width).length;
      const available = length - this.cursorLine;
      if (available <= 0) {
        this.cursorUnit += 1;
        this.cursorLine = 0;
        continue;
      }
      if (remaining < available) {
        this.cursorLine += remaining;
        return;
      }
      remaining -= available;
      this.cursorUnit += 1;
      this.cursorLine = 0;
    }
    if (this.cursorUnit >= units.length) {
      this.cursorUnit = units.length;
      this.cursorLine = 0;
    }
  }

  private moveBackward(delta: number, width: number): void {
    const units = this.model.units;
    let remaining = delta;
    while (remaining > 0) {
      if (this.cursorLine > 0) {
        const take = Math.min(remaining, this.cursorLine);
        this.cursorLine -= take;
        remaining -= take;
        continue;
      }
      if (this.cursorUnit === 0) break;
      if (this.cursorUnit > units.length) {
        this.cursorUnit = units.length;
        this.cursorLine = 0;
      }
      this.cursorUnit -= 1;
      const length =
        this.cursorUnit >= units.length ? 0 : this.unitLines(this.cursorUnit, width).length;
      this.cursorLine = length;
      if (length === 0) continue;
    }
  }

  private collect(width: number, height: number): string[] {
    const units = this.model.units;
    const rows: string[] = [];
    let index = this.cursorUnit;
    let line = this.cursorLine;
    while (rows.length < height && index < units.length) {
      if (index >= units.length) break;
      const lines = this.unitLines(index, width);
      if (lines.length === 0 || line >= lines.length) {
        index += 1;
        line = 0;
        continue;
      }
      const take = Math.min(height - rows.length, lines.length - line);
      for (let offset = 0; offset < take; offset += 1) {
        const row = lines[line + offset];
        if (row !== undefined) rows.push(row);
      }
      line += take;
      if (line >= lines.length) {
        index += 1;
        line = 0;
      }
    }
    return rows;
  }

  private settleBottom(width: number, height: number): void {
    const rows = this.collect(width, height);
    if (rows.length >= height) return;
    const deficit = height - rows.length;
    const beforeUnit = this.cursorUnit;
    const beforeLine = this.cursorLine;
    this.moveBackward(deficit, width);
    if (this.cursorUnit !== beforeUnit || this.cursorLine !== beforeLine) {
      this.clampCursor(width);
    }
  }

  private unitLines(index: number, width: number): readonly string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    const unit = this.model.units[index];
    if (unit === undefined) return [];
    const run = this.runByIndex.get(index);
    if (run !== undefined) {
      if (run.start !== index) return [];
      const key = `run|${run.calls.map((call) => call.name).join(",")}|${safeWidth}`;
      const cached = this.cache.get(key);
      if (cached !== undefined) return cached;
      const lines = this.renderCallRun(run, safeWidth);
      if (this.cache.size >= MAX_CACHE_ENTRIES) this.cache.clear();
      this.cache.set(key, lines);
      return lines;
    }
    const key = this.unitCacheKey(unit, safeWidth);
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const lines = this.renderUnit(unit, safeWidth);
    if (this.cache.size >= MAX_CACHE_ENTRIES) this.cache.clear();
    this.cache.set(key, lines);
    return lines;
  }

  private unitCacheKey(unit: TranscriptUnit, width: number): string {
    const style = `${this.style.showThinking ? "h" : "-"}${this.style.expanded ? "e" : "-"}${
      this.style.showInfo ? "i" : "-"
    }`;
    const message = unit.message;
    const messageKey =
      message === undefined
        ? ""
        : [
            message.role,
            message.toolName ?? "",
            message.toolCallId ?? "",
            message.isError === true ? "err" : "",
            message.stopReason ?? "",
            message.errorMessage ?? "",
            ...message.blocks.map((block) => blockSignature(block)),
          ].join(",");
    const resultsKey =
      unit.toolResults === undefined
        ? ""
        : [...unit.toolResults.entries()]
            .map(([id, result]) => {
              const blocks = result.blocks.map((block) => blockSignature(block)).join(",");
              return `${id}=${result.isError === true ? "err" : "ok"}:${blocks}`;
            })
            .join(";");
    const textKey =
      unit.kind === "header"
        ? (unit.text ?? "")
        : unit.text === undefined
          ? ""
          : textSignature(unit.text);
    return [
      unit.kind,
      unit.entryId,
      unit.entryKind,
      unit.date ?? "",
      String(unit.messageIndex ?? 0),
      messageKey,
      resultsKey,
      textKey,
      String(unit.head ?? ""),
      style,
      String(width),
    ].join("|");
  }

  private createMarkdownTheme(): MarkdownTheme {
    const theme = this.options.theme;
    return {
      heading: (text) => theme.fg("mdHeading", text),
      link: (text) => theme.fg("mdLink", text),
      linkUrl: (text) => theme.fg("mdLinkUrl", text),
      code: (text) => theme.fg("mdCode", text),
      codeBlock: (text) => theme.fg("mdCodeBlock", text),
      codeBlockBorder: (text) => theme.fg("mdCodeBlockBorder", text),
      quote: (text) => theme.fg("mdQuote", text),
      quoteBorder: (text) => theme.fg("mdQuoteBorder", text),
      hr: (text) => theme.fg("mdHr", text),
      listBullet: (text) => theme.fg("mdListBullet", text),
      bold: (text) => theme.bold(text),
      italic: (text) => theme.italic(text),
      underline: (text) => theme.underline(text),
      strikethrough: (text) => theme.strikethrough(text),
    };
  }

  private renderUnit(unit: TranscriptUnit, width: number): string[] {
    switch (unit.kind) {
      case "header":
        return this.renderHeader(unit, width);
      case "user":
        return this.renderUser(unit, width);
      case "assistant":
      case "message":
        return this.renderAssistant(unit, width);
      case "system":
        return this.renderSystem(unit, width);
      case "toolResult":
        return this.renderStandaloneToolResult(unit, width);
      case "reset":
        return this.renderReset(unit, width);
      case "data":
        return this.renderData(unit, width);
    }
  }

  private muted(text: string): string {
    return this.options.theme.fg("muted", text);
  }

  private dim(text: string): string {
    return this.options.theme.fg("dim", text);
  }

  private wrap(text: string, width: number): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    if (text === "") return [""];
    return wrapTextWithAnsi(text, safeWidth).map((line) =>
      truncateToWidth(line, safeWidth, "…", false),
    );
  }

  private fitLine(text: string, width: number): string {
    return truncateToWidth(text, Math.max(1, width), "…", false);
  }

  private padLine(text: string, width: number): string {
    const safeWidth = Math.max(1, width);
    const visible = visibleWidth(text);
    if (visible >= safeWidth) return truncateToWidth(text, safeWidth, "…", false);
    return text + " ".repeat(safeWidth - visible);
  }

  private infoLine(unit: TranscriptUnit, width: number): string {
    const date = unit.date === undefined ? "" : ` · ${unit.date}`;
    return this.fitLine(this.dim(`#${unit.entryId} ${unit.entryKind}${date}`), width);
  }

  private renderMarkdown(
    text: string,
    width: number,
    paddingX: number,
    paddingY: number,
    defaultStyle: DefaultTextStyle | undefined,
    collapsible: boolean,
  ): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    const preview = collapsible && !this.style.expanded ? collapseText(text) : { text, omitted: 0 };
    if (preview.text === "" && preview.omitted === 0) return [];
    const markdown = new Markdown(
      preview.text,
      paddingX,
      paddingY,
      this.markdownTheme,
      defaultStyle,
    );
    const lines = [...markdown.render(safeWidth)];
    if (preview.omitted > 0) {
      lines.push(
        this.noteLine(
          `… ${preview.omitted} more ${preview.omitted === 1 ? "line" : "lines"} (o to expand)`,
          safeWidth,
          paddingX,
          defaultStyle?.bgColor,
        ),
      );
    }
    return lines;
  }

  private noteLine(
    note: string,
    width: number,
    paddingX: number,
    bgColor?: (text: string) => string,
  ): string {
    const safeWidth = Math.max(1, width);
    const innerWidth = Math.max(1, safeWidth - paddingX * 2);
    const clipped = truncateToWidth(note, innerWidth, "…", false);
    const left = " ".repeat(paddingX);
    const right = " ".repeat(Math.max(0, safeWidth - paddingX - visibleWidth(clipped)));
    const line = left + clipped + right;
    const colored = this.muted(line);
    return bgColor === undefined ? colored : bgColor(this.padLine(colored, safeWidth));
  }

  private renderHeader(unit: TranscriptUnit, width: number): string[] {
    const text = unit.text ?? "";
    if (text === "") return [];
    const out: string[] = [];
    for (const line of text.split("\n")) out.push(...this.wrap(line, width));
    return out;
  }

  private renderPromptBlock(label: string, body: string, width: number): string[] {
    const theme = this.options.theme;
    const safeWidth = Math.max(1, Math.floor(width));
    const inner: string[] = [` ${theme.bold(theme.fg("customMessageLabel", label))}`];
    if (body !== "") {
      inner.push(
        ...this.renderMarkdown(
          body,
          safeWidth,
          1,
          0,
          {
            color: (part) => theme.fg("customMessageText", part),
            bgColor: (part) => theme.bg("customMessageBg", part),
          },
          true,
        ),
      );
    }
    const fill = theme.bg("customMessageBg", " ".repeat(safeWidth));
    const rows = inner.map((line) => theme.bg("customMessageBg", this.padLine(line, safeWidth)));
    return [fill, ...rows, fill];
  }

  private renderQuoted(label: string, text: string, width: number): string[] {
    const theme = this.options.theme;
    const safeWidth = Math.max(1, Math.floor(width));
    const out: string[] = [...this.wrap(` ${theme.bold(theme.fg("mdQuote", label))}`, safeWidth)];
    const preview = this.style.expanded ? { text, omitted: 0 } : collapseText(text);
    const prefix = safeWidth >= 4 ? ` ${theme.fg("mdQuoteBorder", "│")} ` : "";
    const prefixWidth = safeWidth >= 4 ? 3 : 0;
    const bodyWidth = Math.max(1, safeWidth - prefixWidth);
    const pushRow = (content: string): void => {
      for (const row of this.wrap(content, bodyWidth)) out.push(prefix + row);
    };
    if (preview.text !== "") {
      for (const line of preview.text.split("\n")) pushRow(theme.fg("dim", line));
    }
    if (preview.omitted > 0) {
      const noun = preview.omitted === 1 ? "line" : "lines";
      pushRow(this.muted(`… ${preview.omitted} more ${noun} (o to expand)`));
    }
    return out;
  }

  private renderUser(unit: TranscriptUnit, width: number): string[] {
    const message = unit.message;
    if (message === undefined) return [];
    const theme = this.options.theme;
    const out: string[] = [];
    if (this.style.showInfo) out.push("", this.infoLine(unit, width));
    const texts: string[] = [];
    const extras: string[] = [];
    for (const block of message.blocks) {
      if (block.type === "text") {
        if (block.text !== "") texts.push(block.text);
      } else {
        extras.push(blockFallbackText(block));
      }
    }
    if (texts.length > 0) {
      const text = texts.join("\n\n");
      const prompt = splitDreamPrompt(text);
      if (prompt.data !== undefined || text.trimStart().startsWith(ROUND_REQUEST_OPEN)) {
        out.push("");
        out.push(
          ...this.renderPromptBlock(
            "Dream prompt · input (not a model action)",
            prompt.instructions.trim(),
            width,
          ),
        );
        out.push("");
        if (prompt.data !== undefined) {
          out.push(
            ...this.renderQuoted(
              prompt.dataTag === "run-header"
                ? "Quoted data from <run-header> · project, active domains & scan window (DATA, not dream model actions)"
                : "Quoted data from <memory-data> · captures & memory libraries (DATA, not dream model actions)",
              prompt.data,
              width,
            ),
          );
        }
      } else {
        out.push(
          ...this.renderMarkdown(
            text,
            width,
            1,
            1,
            {
              color: (part) => theme.fg("userMessageText", part),
              bgColor: (part) => theme.bg("userMessageBg", part),
            },
            true,
          ),
        );
      }
    }
    for (const extra of extras) {
      out.push(...this.wrap(` ${this.dim(extra)}`, width));
    }
    return out;
  }

  private renderCallRun(run: CallRun, width: number): string[] {
    const theme = this.options.theme;
    const names = [...new Set(run.calls.map((call) => sanitizeCallText(call.name)))];
    const text = theme.bold(
      ` Dream model action · ${run.calls.length} tools (${names.join(", ")}) `,
    );
    const clipped = truncateToWidth(text, Math.max(1, Math.floor(width) - 2), "…", false);
    return ["", this.paintBgRow(clipped, "toolPendingBg", width)];
  }

  private renderAssistant(unit: TranscriptUnit, width: number): string[] {
    const message = unit.message;
    if (message === undefined) return [];
    const theme = this.options.theme;
    const out: string[] = [];
    if (this.style.showInfo) out.push("", this.infoLine(unit, width));
    const blocks = message.blocks;
    const hasToolCalls = blocks.some((block) => block.type === "toolCall");
    const hasVisibleText = blocks.some(
      (block) =>
        (block.type === "text" && block.text.trim() !== "") ||
        (block.type === "thinking" && this.style.showThinking && block.thinking.trim() !== "") ||
        block.type === "image" ||
        block.type === "other",
    );
    const showsStopLine =
      message.stopReason === "length" ||
      (!hasToolCalls && (message.stopReason === "aborted" || message.stopReason === "error"));
    if (unit.kind === "assistant" && (hasVisibleText || showsStopLine)) {
      out.push("");
      out.push(...this.wrap(` ${theme.bold(theme.fg("accent", "Dream model"))}`, width));
    } else if (unit.kind === "assistant") {
      out.push("");
    }
    let needsSpacer = false;
    const addVisible = (lines: string[]): void => {
      if (lines.length === 0) return;
      if (needsSpacer && out.length > 0 && out[out.length - 1] !== "") out.push("");
      needsSpacer = false;
      out.push(...lines);
    };
    for (let index = 0; index < blocks.length; index += 1) {
      const block = blocks[index];
      if (block === undefined) continue;
      if (block.type === "text") {
        const text = block.text.trim();
        if (text === "") continue;
        addVisible(this.renderMarkdown(text, width, 1, 0, undefined, true));
        continue;
      }
      if (block.type === "thinking") {
        const run: string[] = [];
        let cursor = index;
        for (; cursor < blocks.length; cursor += 1) {
          const candidate = blocks[cursor];
          if (candidate === undefined || candidate.type !== "thinking") break;
          const thinking = candidate.thinking.trim();
          if (thinking !== "") run.push(thinking);
        }
        index = cursor - 1;
        if (run.length === 0) continue;
        if (this.style.showThinking) {
          addVisible(
            this.renderMarkdown(
              run.join("\n\n"),
              width,
              1,
              0,
              {
                color: (text) => theme.fg("thinkingText", text),
                italic: true,
              },
              true,
            ),
          );
        } else {
          const label = theme.italic(theme.fg("thinkingText", HIDDEN_THINKING_LABEL));
          addVisible(this.wrap(` ${label}`, width));
        }
        needsSpacer = true;
        continue;
      }
      if (block.type === "image" || block.type === "other") {
        addVisible(this.wrap(` ${this.dim(blockFallbackText(block))}`, width));
        needsSpacer = true;
      }
    }
    if (message.stopReason === "length") {
      out.push("");
      out.push(
        ...this.wrap(` ${theme.fg("error", "Response was truncated before completion.")}`, width),
      );
    } else if (!hasToolCalls && message.stopReason === "aborted") {
      const detail =
        message.errorMessage !== undefined &&
        message.errorMessage !== "" &&
        message.errorMessage !== "Request was aborted"
          ? message.errorMessage
          : "Operation aborted";
      out.push("");
      out.push(...this.wrap(` ${theme.fg("error", detail)}`, width));
    } else if (!hasToolCalls && message.stopReason === "error") {
      out.push("");
      out.push(
        ...this.wrap(
          ` ${theme.fg("error", `Error: ${message.errorMessage ?? "Unknown error"}`)}`,
          width,
        ),
      );
    }
    for (const block of blocks) {
      if (block.type !== "toolCall") continue;
      const result = block.id === undefined ? undefined : unit.toolResults?.get(block.id);
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
      out.push(...this.renderToolCall(block.name, block.arguments, result, width));
    }
    return out;
  }

  private renderSystem(unit: TranscriptUnit, width: number): string[] {
    const message = unit.message;
    if (message === undefined) return [];
    const out: string[] = [];
    if (this.style.showInfo) out.push("", this.infoLine(unit, width));
    const text = message.blocks
      .map((block) => blockFallbackText(block))
      .filter((part) => part.trim() !== "")
      .join("\n\n");
    if (text === "") return out;
    const theme = this.options.theme;
    out.push("");
    out.push(
      ...this.wrap(
        ` ${theme.bold(theme.fg("muted", "Runtime record · system (not dream model action)"))}`,
        width,
      ),
    );
    for (const line of text.split("\n")) out.push(...this.wrap(`  ${this.dim(line)}`, width));
    return out;
  }

  private renderStandaloneToolResult(unit: TranscriptUnit, width: number): string[] {
    const message = unit.message;
    if (message === undefined) return [];
    const out: string[] = [];
    if (this.style.showInfo) out.push("", this.infoLine(unit, width));
    const name = message.toolName ?? "toolResult";
    const output = this.toolResultText(message);
    const rows: string[] = [this.toolResultHeader(name, message.isError === true)];
    if (output !== "") {
      const lines = trimTrailingBlankRows(output.split("\n"));
      const shown = this.style.expanded ? lines : lines.slice(0, TRANSCRIPT_PREVIEW_LINES);
      for (const line of shown) rows.push(this.options.theme.fg("toolOutput", line));
      const remaining = lines.length - shown.length;
      if (remaining > 0) {
        rows.push(this.muted(`... (${remaining} more lines, o to expand)`));
      }
    }
    out.push("");
    out.push(
      ...this.renderToolBlock(
        rows,
        width,
        message.isError === true ? "toolErrorBg" : "toolSuccessBg",
      ),
    );
    return out;
  }

  private toolResultText(result: DreamViewMessage): string {
    const parts: string[] = [];
    for (const block of result.blocks) {
      if (block.type === "text") {
        parts.push(sanitizeTerminalText(block.text));
      } else if (block.type === "image") {
        parts.push(`[image: ${block.mimeType ?? "unknown"}]`);
      } else if (block.type === "other") {
        parts.push(sanitizeTerminalText(block.json));
      }
    }
    return parts.join("\n");
  }

  private toolResultHeader(name: string, isError: boolean): string {
    const theme = this.options.theme;
    const toolName = name === "" ? "tool" : name;
    const status = isError ? "error" : "success";
    return theme.bold(
      theme.fg(isError ? "error" : "success", `Tool result · ${toolName} · ${status}`),
    );
  }

  private renderToolCall(
    name: string,
    args: unknown,
    result: DreamViewMessage | undefined,
    width: number,
  ): string[] {
    const theme = this.options.theme;
    const bgToken: "toolPendingBg" | "toolSuccessBg" | "toolErrorBg" =
      result === undefined
        ? "toolPendingBg"
        : result.isError === true
          ? "toolErrorBg"
          : "toolSuccessBg";
    const rows: string[] = [];
    const duration =
      result?.durationMs === undefined ? undefined : formatToolDuration(result.durationMs);
    rows.push(
      `${theme.fg("toolTitle", theme.bold("Dream model action · "))}${this.formatCallLine(
        name,
        args,
        this.style.expanded,
      )}${duration === undefined ? "" : `  ${this.muted(duration)}`}`,
    );
    if (this.style.expanded) rows.push(...this.expandedArgumentLines(args));
    if (result === undefined) {
      rows.push(this.muted("(no result recorded)"));
    } else {
      rows.push(this.toolResultHeader(result.toolName ?? name, result.isError === true));
      const output = this.toolResultText(result);
      if (output !== "") {
        const lines = trimTrailingBlankRows(output.split("\n"));
        const shown = this.style.expanded ? lines : lines.slice(0, TRANSCRIPT_PREVIEW_LINES);
        for (const line of shown) rows.push(theme.fg("toolOutput", line));
        const remaining = lines.length - shown.length;
        if (remaining > 0) {
          rows.push(this.muted(`... (${remaining} more lines, o to expand)`));
        }
      }
    }
    return this.renderToolBlock(rows, width, bgToken);
  }

  /** One pi-style call line for the given tool arguments. */
  private formatCallLine(name: string, args: unknown, expanded: boolean): string {
    const theme = this.options.theme;
    const tool = (word: string): string =>
      theme.fg("toolTitle", theme.bold(sanitizeCallText(word)));
    const toolName = sanitizeCallText(name === "" ? "tool" : name);
    if (args === null || args === undefined) return tool(toolName);
    const record =
      typeof args === "object" && !Array.isArray(args)
        ? (args as Record<string, unknown>)
        : undefined;
    if (toolName === "bash" || toolName === "powershell") {
      const prompt = toolName === "bash" ? "$" : "PS>";
      const command = argText(record?.command);
      const display = command === null ? this.invalidArg() : command !== "" ? command : "...";
      const timeout = record?.timeout;
      const suffix =
        timeout === undefined || timeout === null || timeout === false
          ? ""
          : this.muted(` (timeout ${shownArg(timeout)}s)`);
      return theme.fg("toolTitle", theme.bold(`${prompt} ${display}`)) + suffix;
    }
    if (toolName === "read") {
      const range = this.formatReadRange(record?.offset, record?.limit);
      return `${tool("read")} ${this.pathText(record?.file_path ?? record?.path)}${
        range === "" ? "" : theme.fg("warning", range)
      }`;
    }
    if (toolName === "write") {
      const content = argText(record?.content);
      const count = content === null || content === "" ? undefined : contentLineCount(content);
      return `${tool("write")} ${this.pathText(record?.file_path ?? record?.path)}${
        count === undefined ? "" : this.muted(` (${count} ${count === 1 ? "line" : "lines"})`)
      }`;
    }
    if (toolName === "edit") {
      const edits = record?.edits;
      const count =
        Array.isArray(edits) && edits.length > 0
          ? edits.length
          : typeof record?.oldText === "string" && typeof record?.newText === "string"
            ? 1
            : undefined;
      return `${tool("edit")} ${this.pathText(record?.file_path ?? record?.path)}${
        count === undefined ? "" : this.muted(` (${count} ${count === 1 ? "edit" : "edits"})`)
      }`;
    }
    if (toolName === "grep") {
      const pattern = argText(record?.pattern);
      const glob = argText(record?.glob);
      const limit = record?.limit;
      let text = `${tool("grep")} ${
        pattern === null ? this.invalidArg() : theme.fg("accent", `/${pattern}/`)
      }`;
      text += theme.fg("toolOutput", ` in ${this.searchPath(record?.path)}`);
      if (glob) text += theme.fg("toolOutput", ` (${glob})`);
      if (limit !== undefined && limit !== null) {
        text += theme.fg("toolOutput", ` limit ${shownArg(limit)}`);
      }
      return text;
    }
    if (toolName === "find") {
      const pattern = argText(record?.pattern);
      let text = `${tool("find")} ${
        pattern === null ? this.invalidArg() : theme.fg("accent", pattern)
      }`;
      text += theme.fg("toolOutput", ` in ${this.searchPath(record?.path)}`);
      const limit = record?.limit;
      if (limit !== undefined && limit !== null) {
        text += theme.fg("toolOutput", ` (limit ${shownArg(limit)})`);
      }
      return text;
    }
    if (toolName === "ls") {
      const limit = record?.limit;
      return `${tool("ls")} ${this.pathText(record?.path, ".")}${
        limit === undefined || limit === null
          ? ""
          : theme.fg("toolOutput", ` (limit ${shownArg(limit)})`)
      }`;
    }
    if (toolName === "codemode") return tool("codemode");
    return this.genericCallLine(toolName, args, expanded);
  }

  private genericCallLine(name: string, args: unknown, expanded: boolean): string {
    const theme = this.options.theme;
    const entries: [string, unknown][] =
      typeof args === "object" && args !== null && !Array.isArray(args)
        ? Object.entries(args as Record<string, unknown>)
        : args == null
          ? []
          : [["args", args]];
    const tool = theme.fg("toolTitle", theme.bold(sanitizeCallText(name)));
    if (entries.length === 0) return tool;
    const pairs = entries
      .map(([key, value]) => `${sanitizeCallText(key)}=${pairValue(value)}`)
      .join(" ");
    const preview =
      !expanded && pairs.length > TRANSCRIPT_COLLAPSED_ARGS_CHARS
        ? `${pairs.slice(0, TRANSCRIPT_COLLAPSED_ARGS_CHARS - 3)}...`
        : pairs;
    return `${tool} ${this.muted(preview)}`;
  }

  private formatReadRange(offset: unknown, limit: unknown): string {
    const start = parseLineNumber(offset);
    if (start === undefined) return "";
    const count = parseLineNumber(limit);
    if (count === undefined) return `:${start + 1}`;
    return `:${start + 1}-${start + count}`;
  }

  private pathText(value: unknown, emptyFallback?: string): string {
    const theme = this.options.theme;
    const raw = argText(value);
    if (raw === null) return this.invalidArg();
    const text = raw || emptyFallback;
    if (!text) return theme.fg("toolOutput", "...");
    return theme.fg("accent", this.shortenHome(text));
  }

  private searchPath(value: unknown): string {
    const raw = argText(value);
    if (raw === null) return this.invalidArg();
    return this.shortenHome(raw || ".");
  }

  private shortenHome(path: string): string {
    const home = homedir();
    return path.startsWith(home) ? `~${path.slice(home.length)}` : path;
  }

  private invalidArg(): string {
    return this.options.theme.fg("error", "[invalid arg]");
  }

  private expandedArgumentLines(args: unknown): string[] {
    if (args === null || args === undefined) return [];
    const entries: [string, unknown][] =
      typeof args === "object" && !Array.isArray(args)
        ? Object.entries(args as Record<string, unknown>)
        : [["args", args]];
    const lines: string[] = [];
    for (const [key, value] of entries) {
      const text =
        typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value));
      const clean = sanitizeCallText(text);
      const valueLines = clean.split("\n");
      lines.push(this.muted(`  ${sanitizeCallText(key)}: ${valueLines[0] ?? ""}`));
      for (const continuation of valueLines.slice(1)) {
        lines.push(this.muted(`    ${continuation}`));
      }
    }
    return lines;
  }

  /** Wrap text and paint every row full width on a call status background. */
  private paintBgRows(
    text: string,
    bgToken: "toolPendingBg" | "toolSuccessBg" | "toolErrorBg",
    width: number,
  ): string[] {
    const theme = this.options.theme;
    const safeWidth = Math.max(1, Math.floor(width));
    const innerWidth = Math.max(1, safeWidth - 2);
    const wrapped = wrapTextWithAnsi(text, innerWidth);
    return wrapped.map((line) => {
      const padding = " ".repeat(Math.max(0, safeWidth - 1 - visibleWidth(line)));
      return theme.bg(bgToken, this.padLine(` ${line}${padding}`, safeWidth));
    });
  }

  private paintBgRow(
    text: string,
    bgToken: "toolPendingBg" | "toolSuccessBg" | "toolErrorBg",
    width: number,
  ): string {
    return this.paintBgRows(text, bgToken, width)[0] ?? "";
  }

  private renderToolBlock(
    rows: readonly string[],
    width: number,
    bgToken: "toolPendingBg" | "toolSuccessBg" | "toolErrorBg",
  ): string[] {
    return rows.flatMap((row) => this.paintBgRows(row, bgToken, width));
  }

  private renderReset(unit: TranscriptUnit, width: number): string[] {
    const safeWidth = Math.max(1, width);
    const head = unit.head === undefined ? "" : ` · head #${unit.head}`;
    const date = unit.date === undefined ? "" : ` · ${unit.date}`;
    const label = ` Runtime reset #${unit.entryId}${head}${date} `;
    const labelWidth = visibleWidth(label);
    if (labelWidth >= safeWidth) {
      return ["", this.fitLine(this.muted(label.trim()), safeWidth)];
    }
    const side = Math.floor((safeWidth - labelWidth) / 2);
    const line =
      this.options.theme.fg("borderMuted", "─".repeat(side)) +
      this.muted(label) +
      this.options.theme.fg("borderMuted", "─".repeat(Math.max(0, safeWidth - labelWidth - side)));
    return ["", line];
  }

  private renderData(unit: TranscriptUnit, width: number): string[] {
    const out: string[] = [];
    if (this.style.showInfo) out.push("", this.infoLine(unit, width));
    if (!this.style.showInfo) {
      const date = unit.date === undefined ? "" : ` · ${unit.date}`;
      out.push(
        "",
        this.fitLine(
          this.options.theme.fg(
            "toolTitle",
            `Runtime data · #${unit.entryId} ${unit.entryKind}${date}`,
          ),
          width,
        ),
      );
    }
    const lines = (unit.text ?? "").split("\n");
    const shown = this.style.expanded ? lines : lines.slice(0, TRANSCRIPT_PREVIEW_LINES);
    for (const line of shown) out.push(...this.wrap(this.dim(line), width));
    const remaining = lines.length - shown.length;
    if (remaining > 0) {
      out.push(...this.wrap(this.muted(`... (${remaining} more lines, o to expand)`), width));
    }
    return out;
  }
}
