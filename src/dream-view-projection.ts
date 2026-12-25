/**
 * Pure projection and parsing helpers for durable dream transcripts.
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import {
  DREAM_PROJECT_STATE_TTL_MS,
  type DreamProjectState,
  projectStateProgress,
} from "./dream-state.js";
import type {
  DreamViewBlock,
  DreamViewCheckpoint,
  DreamViewDataBuilder,
  DreamViewEntry,
  DreamViewMessage,
  DreamViewProgress,
  DreamViewProjectData,
  DreamViewUsage,
} from "./dream-view.js";
import { errorText } from "./errors.js";
import { formatDate } from "./format-date.js";

export interface RawMessage {
  readonly role?: unknown;
  readonly content?: unknown;
  readonly timestamp?: unknown;
  readonly provider?: unknown;
  readonly model?: unknown;
  readonly stopReason?: unknown;
  readonly errorMessage?: unknown;
  readonly durationMs?: unknown;
  readonly thinkingLevel?: unknown;
  readonly toolCallId?: unknown;
  readonly toolName?: unknown;
  readonly isError?: unknown;
  readonly usage?: unknown;
}

export interface RawEntryRecord {
  readonly id?: unknown;
  readonly conversationId?: unknown;
  readonly kind?: unknown;
  readonly model?: unknown;
  readonly data?: unknown;
  readonly head?: unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function toProjectData(builder: DreamViewDataBuilder): DreamViewProjectData {
  return {
    name: builder.name,
    directory: builder.directory,
    projectKeys: [...builder.projectKeys],
    conversations: [...builder.conversations],
    entries: [...builder.entries],
    documents: [...builder.documents],
    checkpoints: [...builder.checkpoints],
    ...(builder.progress === undefined ? {} : { progress: builder.progress }),
  };
}

const PROGRESS_TEXT_FIELDS = [
  "outcome",
  "stage",
  "model",
  "project",
  "error",
  "reportPath",
  "updatedAt",
  "finishedAt",
] as const;
const PROGRESS_NUMBER_FIELDS = [
  "total",
  "scanned",
  "outsideWindow",
  "unreadable",
  "consumed",
  "remaining",
  "queued",
  "duplicates",
  "quarantined",
  "skipped",
  "refusedCollision",
  "attempt",
  "attempts",
] as const;

/** Parse the runtime document's `progress` record, dropping unknown fields. */
export function parseProgress(raw: unknown): DreamViewProgress | undefined {
  if (!isRecord(raw)) return undefined;
  const fields: Record<string, string | number> = {};
  for (const field of PROGRESS_TEXT_FIELDS) {
    const value = stringValue(raw[field]);
    if (value !== undefined) fields[field] = value;
  }
  for (const field of PROGRESS_NUMBER_FIELDS) {
    const value = numberValue(raw[field]);
    if (value !== undefined) fields[field] = value;
  }
  return Object.keys(fields).length === 0 ? undefined : (fields as DreamViewProgress);
}

export function stateToViewProgress(
  state: DreamProjectState | undefined,
  options: { now?: number | Date; stateTtlMs?: number },
): DreamViewProgress | undefined {
  if (state === undefined) return undefined;
  const projected = projectStateProgress(state, {
    ...(options.now === undefined ? {} : { now: options.now }),
    ttlMs: options.stateTtlMs ?? DREAM_PROJECT_STATE_TTL_MS,
  });
  if (projected === undefined) return undefined;
  const updatedAt = state.active?.heartbeatAt ?? state.last?.finishedAt;
  return {
    ...projected,
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
}

function usageValue(value: unknown): DreamViewUsage | undefined {
  if (!isRecord(value)) return undefined;
  const input = numberValue(value.input);
  const output = numberValue(value.output);
  const cacheRead = numberValue(value.cacheRead);
  const cacheWrite = numberValue(value.cacheWrite);
  const reasoning = numberValue(value.reasoning);
  const totalTokens = numberValue(value.totalTokens);
  const cost = numberValue(value.cost);
  const usage: DreamViewUsage = {
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(cost === undefined ? {} : { cost }),
  };
  return Object.keys(usage).length === 0 ? undefined : usage;
}

function safeJsonText(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function messageBlocks(content: unknown): DreamViewBlock[] {
  if (typeof content === "string") {
    return content === "" ? [] : [{ type: "text", text: content }];
  }
  if (!Array.isArray(content)) {
    if (content === undefined || content === null) return [];
    return [{ type: "other", json: safeJsonText(content) }];
  }
  const blocks: DreamViewBlock[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      if (part !== "") blocks.push({ type: "text", text: part });
      continue;
    }
    if (!isRecord(part)) continue;
    if (part.type === "text" && typeof part.text === "string") {
      if (part.text !== "") blocks.push({ type: "text", text: part.text });
    } else if (part.type === "thinking" && typeof part.thinking === "string") {
      if (part.thinking !== "") blocks.push({ type: "thinking", thinking: part.thinking });
    } else if (part.type === "toolCall") {
      const name = typeof part.name === "string" && part.name !== "" ? part.name : "tool";
      const id = stringValue(part.id);
      blocks.push({
        type: "toolCall",
        name,
        ...(id === undefined ? {} : { id }),
        ...(part.arguments === undefined ? {} : { arguments: part.arguments }),
      });
    } else if (part.type === "image") {
      const mimeType = stringValue(part.mimeType);
      blocks.push({ type: "image", ...(mimeType === undefined ? {} : { mimeType }) });
    } else {
      blocks.push({ type: "other", json: safeJsonText(part) });
    }
  }
  return blocks;
}

function toDreamViewMessage(message: RawMessage): DreamViewMessage {
  const role = typeof message.role === "string" && message.role !== "" ? message.role : "message";
  const timestamp = numberValue(message.timestamp);
  const provider = stringValue(message.provider);
  const model = stringValue(message.model);
  const stopReason = stringValue(message.stopReason);
  const errorMessage = stringValue(message.errorMessage);
  const durationMs = numberValue(message.durationMs);
  const thinkingLevel = stringValue(message.thinkingLevel);
  const toolCallId = stringValue(message.toolCallId);
  const toolName = stringValue(message.toolName);
  const isError = typeof message.isError === "boolean" ? message.isError : undefined;
  const usage = usageValue(message.usage);
  return {
    role,
    blocks: messageBlocks(message.content),
    ...(timestamp === undefined ? {} : { timestamp }),
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    ...(stopReason === undefined ? {} : { stopReason }),
    ...(errorMessage === undefined ? {} : { errorMessage }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
    ...(toolCallId === undefined ? {} : { toolCallId }),
    ...(toolName === undefined ? {} : { toolName }),
    ...(isError === undefined ? {} : { isError }),
    ...(usage === undefined ? {} : { usage }),
  };
}

function rawMessages(entry: RawEntryRecord): RawMessage[] {
  if (!Array.isArray(entry.model)) return [];
  return (entry.model as readonly unknown[]).filter(isRecord) as RawMessage[];
}

function blockText(block: DreamViewBlock): string {
  if (block.type === "text") return block.text;
  if (block.type === "thinking") return `[thinking]\n${block.thinking}`;
  if (block.type === "image") return "[image]";
  if (block.type === "other") return block.json;
  const record: Record<string, unknown> = { type: "toolCall" };
  if (block.id !== undefined) record.id = block.id;
  record.name = block.name;
  if (block.arguments !== undefined) record.arguments = block.arguments;
  return JSON.stringify(record, null, 2) ?? String(record);
}

function extractEntryText(
  messages: readonly DreamViewMessage[],
  data: string | undefined,
  head: number | undefined,
): string {
  const chunks: string[] = [];
  for (const message of messages) {
    const body = message.blocks
      .map(blockText)
      .filter((part) => part.trim() !== "")
      .join("\n\n");
    if (body === "") continue;
    if (messages.length === 1) chunks.push(body);
    else chunks.push(`[${message.role}]\n${body}`);
  }
  if (data !== undefined) chunks.push(`Data:\n${data}`);
  if (chunks.length > 0) return chunks.join("\n\n");
  if (head !== undefined) return `Conversation reset (head #${head})`;
  return "(no text)";
}

function dataText(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function entryTimestamp(entry: RawEntryRecord): number | undefined {
  if (Array.isArray(entry.model)) {
    for (const message of entry.model) {
      if (!isRecord(message)) continue;
      const timestamp = numberValue(message.timestamp);
      if (timestamp !== undefined) return timestamp;
    }
  }
  if (isRecord(entry.data)) {
    const dataTimestamp = numberValue(entry.data.timestamp);
    if (dataTimestamp !== undefined) return dataTimestamp;
  }
  return undefined;
}

export function toDreamViewEntry(entry: RawEntryRecord): DreamViewEntry {
  const id = entry.id === undefined ? "?" : String(entry.id);
  const kind = typeof entry.kind === "string" ? entry.kind : "unknown";
  const timestamp = entryTimestamp(entry);
  const date = timestamp === undefined ? undefined : formatDate(new Date(timestamp).toISOString());
  const messages = rawMessages(entry).map(toDreamViewMessage);
  const head = numberValue(entry.head);
  const data = dataText(entry.data);
  return {
    id,
    kind,
    ...(date === undefined ? {} : { date }),
    ...(timestamp === undefined ? {} : { timestamp }),
    text: extractEntryText(messages, data, head),
    messages,
    ...(head === undefined ? {} : { head }),
    ...(data === undefined ? {} : { data }),
  };
}

export function parseCheckpoint(projectKey: string, raw: unknown): DreamViewCheckpoint {
  if (typeof raw !== "string") {
    return { projectKey, error: "unreadable checkpoint value" };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { projectKey, error: "unreadable checkpoint JSON" };
    const lastScannedIds = Array.isArray(parsed.lastScannedIds) ? parsed.lastScannedIds : undefined;
    const pendingArchive = Array.isArray(parsed.pendingArchive) ? parsed.pendingArchive : undefined;
    return {
      projectKey,
      ...(numberValue(parsed.rounds) === undefined ? {} : { rounds: numberValue(parsed.rounds) }),
      ...(stringValue(parsed.lastSuccessAt) === undefined
        ? {}
        : { lastSuccessAt: stringValue(parsed.lastSuccessAt) }),
      ...(lastScannedIds === undefined ? {} : { lastScanned: lastScannedIds.length }),
      ...(pendingArchive === undefined ? {} : { pendingArchive: pendingArchive.length }),
      ...(stringValue(parsed.updatedAt) === undefined
        ? {}
        : { updatedAt: stringValue(parsed.updatedAt) }),
    };
  } catch (error) {
    return { projectKey, error: `unreadable checkpoint JSON (${errorText(error)})` };
  }
}
