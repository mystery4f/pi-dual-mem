/**
 * Read-only accessors for durable dream transcripts stored by pi-durable.
 *
 * The viewer lists durable project directories under `<dataDir>/dream-durable/`
 * plus shared-state-only projects under `<dataDir>/dreams/state/`, and opens each
 * project's JSONL store with `readOnly: true`, so a running dream writer is never
 * touched and no files are written, repaired, or mutated. Shared active/last
 * metadata is projected for every session alongside the durable transcript.
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { type DreamJournalEntry, normalizeDreamJournal } from "./dream.js";
import {
  DREAM_PROJECT_STATE_TTL_MS,
  type DreamProjectState,
  DreamProjectStateStore,
  projectStateProgress,
} from "./dream-state.js";
import { formatDate } from "./format-date.js";
import { encodeProjectKey } from "./project-key.js";

const DURABLE_JSONL_MODULE = "@earendil-works/pi-durable/storage/jsonl/node";
const CHORD_CONTEXT_MODULE = "@earendil-works/chord/context";
const RUNTIME_DOCUMENT_KIND = "pi-dual-mem.dream-runtime";
const PAGE_LIMIT = 200;
const DREAM_DURABLE_DIR = "dream-durable";

const DREAM_STATE_DIR = "dreams/state";
export const DREAM_VIEW_PACKAGE_MESSAGE =
  "Dream view requires the optional @earendil-works/pi-durable package; install it and try /dual-mem dream-view again.";

export type DreamViewModuleLoader = (specifier: string) => Promise<unknown>;

export interface DreamViewProjectSummary {
  readonly name: string;
  readonly directory: string;
}

export interface DreamViewProjectList {
  readonly root: string;
  readonly projects: readonly DreamViewProjectSummary[];
  readonly error?: string;
}

/** Ordering hint for the dream-view project list. */
export interface DreamViewProjectListOptions {
  /** Raw current-project key; its encoded directory is listed first when present. */
  readonly currentProjectKey?: string;
}

export type DreamViewBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "thinking"; readonly thinking: string }
  | {
      readonly type: "toolCall";
      readonly id?: string;
      readonly name: string;
      readonly arguments?: unknown;
    }
  | { readonly type: "image"; readonly mimeType?: string }
  | { readonly type: "other"; readonly json: string };

export interface DreamViewUsage {
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
  readonly reasoning?: number;
  readonly totalTokens?: number;
  readonly cost?: number;
}

export interface DreamViewMessage {
  readonly role: string;
  readonly blocks: readonly DreamViewBlock[];
  readonly timestamp?: number;
  readonly provider?: string;
  readonly model?: string;
  readonly stopReason?: string;
  readonly errorMessage?: string;
  readonly durationMs?: number;
  readonly thinkingLevel?: string;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly isError?: boolean;
  readonly usage?: DreamViewUsage;
}

export interface DreamViewEntry {
  readonly id: string;
  readonly kind: string;
  readonly date?: string;
  readonly timestamp?: number;
  /** Flattened plain-text fallback for older consumers and tests. */
  readonly text: string;
  /** Structured model messages in stored order (empty for entries without model records). */
  readonly messages: readonly DreamViewMessage[];
  readonly head?: number;
  /** Serialized non-message payload for entries that carry a data document. */
  readonly data?: string;
}

export interface DreamViewCheckpoint {
  readonly projectKey: string;
  readonly rounds?: number;
  readonly lastSuccessAt?: string;
  readonly lastScanned?: number;
  readonly pendingArchive?: number;
  readonly updatedAt?: string;
  readonly error?: string;
}

export interface DreamViewDocumentSummary {
  readonly id: string;
  readonly kind: string;
}

export interface DreamViewConversationSummary {
  readonly id: string;
  readonly entryCount: number;
}

/**
 * Dream progress projected from shared project state or the durable runtime
 * document: the fields the in-session progress widget shows (stage, model,
 * record and candidate counts, error, report path).
 */
export interface DreamViewProgress {
  readonly outcome?: string;
  readonly stage?: string;
  readonly model?: string;
  readonly project?: string;
  readonly total?: number;
  readonly scanned?: number;
  readonly outsideWindow?: number;
  readonly unreadable?: number;
  readonly consumed?: number;
  readonly remaining?: number;
  readonly queued?: number;
  readonly duplicates?: number;
  readonly quarantined?: number;
  readonly skipped?: number;
  readonly refusedCollision?: number;
  readonly pending?: number;
  readonly pendingShared?: number;
  readonly pendingLocal?: number;
  readonly attempt?: number;
  readonly attempts?: number;
  readonly error?: string;
  readonly reportPath?: string;
  readonly updatedAt?: string;
}

export interface DreamViewProjectData {
  readonly name: string;
  readonly directory: string;
  readonly projectKeys: readonly string[];
  readonly conversations: readonly DreamViewConversationSummary[];
  readonly entries: readonly DreamViewEntry[];
  readonly documents: readonly DreamViewDocumentSummary[];
  readonly checkpoints: readonly DreamViewCheckpoint[];
  /** Live dream progress from the runtime document, when a run recorded one. */
  readonly progress?: DreamViewProgress;
}

export type DreamViewProjectLoad =
  | { readonly ok: true; readonly data: DreamViewProjectData }
  | {
      readonly ok: false;
      readonly message: string;
      /** Best-effort data read before the failure, so the panel can show what it has. */
      readonly partial?: DreamViewProjectData;
    };

export interface DreamViewLoadOptions {
  readonly loader?: DreamViewModuleLoader;
  /**
   * Best-effort incremental data: called after each conversation is read and
   * after the document metadata, so the panel can render before the full load
   * finishes.
   */
  readonly onPartial?: (data: DreamViewProjectData) => void;
  /** Data directory containing shared project dream state. */
  readonly dataDir?: string;
  /** Clock and heartbeat TTL used when projecting shared state. */
  readonly now?: number | Date;
  readonly stateTtlMs?: number;
}

/** Mutable accumulator so a failed load can still hand back what it read. */
interface DreamViewDataBuilder {
  readonly name: string;
  readonly directory: string;
  readonly projectKeys: Set<string>;
  readonly conversations: DreamViewConversationSummary[];
  readonly entries: DreamViewEntry[];
  readonly documents: DreamViewDocumentSummary[];
  readonly checkpoints: DreamViewCheckpoint[];
  progress?: DreamViewProgress;
}

function toProjectData(builder: DreamViewDataBuilder): DreamViewProjectData {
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
  "pending",
  "pendingShared",
  "pendingLocal",
  "attempt",
  "attempts",
] as const;

/** Parse the runtime document's `progress` record, dropping unknown fields. */
function parseProgress(raw: unknown): DreamViewProgress | undefined {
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

interface RawPage<T> {
  readonly items?: readonly T[];
  readonly next?: unknown;
}

interface RawConversationRecord {
  readonly id?: unknown;
}

interface RawMessage {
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

interface RawEntryRecord {
  readonly id?: unknown;
  readonly conversationId?: unknown;
  readonly kind?: unknown;
  readonly model?: unknown;
  readonly data?: unknown;
  readonly head?: unknown;
}

interface RawDocumentRecord {
  readonly id?: unknown;
  readonly kind?: unknown;
}

interface RawStoredDocument {
  readonly value?: unknown;
}

interface DreamViewStorage {
  scanConversations(
    query: unknown,
    limit: number,
    cursor: unknown,
    context: unknown,
  ): Promise<RawPage<RawConversationRecord>>;
  scanEntries(
    query: unknown,
    limit: number,
    cursor: unknown,
    context: unknown,
  ): Promise<RawPage<RawEntryRecord>>;
  scanDocuments(
    query: unknown,
    limit: number,
    cursor: unknown,
    context: unknown,
  ): Promise<RawPage<RawDocumentRecord>>;
  document(id: unknown, at: unknown, context: unknown): Promise<RawStoredDocument | undefined>;
  close(context: unknown): Promise<void>;
}

interface JsonlModuleLike {
  openNodeJsonlStorage(
    directory: string,
    context: unknown,
    options?: { readonly readOnly?: boolean },
  ): Promise<DreamViewStorage>;
}

interface ChordContextModuleLike {
  readonly BACKGROUND_CONTEXT: unknown;
}

function defaultLoader(specifier: string): Promise<unknown> {
  return import(specifier);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissingDirectory(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT"
  );
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stateToViewProgress(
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

async function listDurableProjectEntries(root: string): Promise<{
  entries: Dirent[];
  missing: boolean;
  error?: unknown;
}> {
  try {
    return { entries: await readdir(root, { withFileTypes: true }), missing: false };
  } catch (error) {
    return { entries: [], missing: isMissingDirectory(error), error };
  }
}

async function listStateProjectEntries(dataDir: string): Promise<Dirent[]> {
  try {
    return await readdir(join(dataDir, DREAM_STATE_DIR), { withFileTypes: true });
  } catch {
    return [];
  }
}
export function dreamDurableRoot(dataDir: string): string {
  return join(dataDir, DREAM_DURABLE_DIR);
}

export async function listDreamViewProjects(
  dataDir: string,
  options: DreamViewProjectListOptions = {},
): Promise<DreamViewProjectList> {
  const root = dreamDurableRoot(dataDir);
  const durable = await listDurableProjectEntries(root);
  if (!durable.missing && durable.error !== undefined) {
    return {
      root,
      projects: [],
      error: `Could not read durable dream transcripts: ${errorText(durable.error)}`,
    };
  }
  const projects: DreamViewProjectSummary[] = durable.entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name, directory: join(root, entry.name) }));
  const seen = new Set(projects.map((project) => project.name));
  const stateStore = new DreamProjectStateStore(dataDir);
  for (const entry of await listStateProjectEntries(dataDir)) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const encodedName = entry.name.slice(0, -".json".length);
    if (seen.has(encodedName)) continue;
    const state = await stateStore.loadEncoded(encodedName);
    if (state === undefined) continue;
    seen.add(encodedName);
    projects.push({ name: encodedName, directory: join(root, encodedName) });
  }
  const currentEncoded =
    options.currentProjectKey === undefined
      ? undefined
      : encodeProjectKey(options.currentProjectKey);
  projects.sort((left, right) => {
    const leftCurrent = left.name === currentEncoded;
    const rightCurrent = right.name === currentEncoded;
    if (leftCurrent !== rightCurrent) return leftCurrent ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
  return { root, projects };
}

async function loadModule<T>(loader: DreamViewModuleLoader, specifier: string): Promise<T> {
  return (await loader(specifier)) as T;
}

async function collectPages<T>(scan: (cursor: unknown) => Promise<RawPage<T>>): Promise<T[]> {
  const items: T[] = [];
  let cursor: unknown;
  for (let page = 0; page < 1000; page += 1) {
    const result = await scan(cursor);
    if (Array.isArray(result.items)) items.push(...result.items);
    if (result.next === undefined) return items;
    cursor = result.next;
  }
  return items;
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

function toDreamViewEntry(entry: RawEntryRecord): DreamViewEntry {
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

function parseCheckpoint(projectKey: string, raw: unknown): DreamViewCheckpoint {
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

export async function loadDreamViewProject(
  directory: string,
  options: DreamViewLoadOptions = {},
): Promise<DreamViewProjectLoad> {
  const loader = options.loader ?? defaultLoader;
  const stateStore =
    options.dataDir === undefined ? undefined : new DreamProjectStateStore(options.dataDir);
  const encodedDirectoryName = basename(directory);
  const sharedState =
    stateStore === undefined ? undefined : await stateStore.loadEncoded(encodedDirectoryName);
  const sharedProgress = stateToViewProgress(sharedState, {
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.stateTtlMs === undefined ? {} : { stateTtlMs: options.stateTtlMs }),
  });
  const sharedOnlyData = (): DreamViewProjectData => ({
    name: basename(directory),
    directory,
    projectKeys: sharedState === undefined ? [] : [sharedState.projectKey],
    conversations: [],
    entries: [],
    documents: [],
    checkpoints: [],
    ...(sharedProgress === undefined ? {} : { progress: sharedProgress }),
  });
  let jsonl: JsonlModuleLike;
  let chord: ChordContextModuleLike;
  try {
    jsonl = await loadModule<JsonlModuleLike>(loader, DURABLE_JSONL_MODULE);
    chord = await loadModule<ChordContextModuleLike>(loader, CHORD_CONTEXT_MODULE);
  } catch (error) {
    if (sharedProgress !== undefined) return { ok: true, data: sharedOnlyData() };
    return { ok: false, message: `${DREAM_VIEW_PACKAGE_MESSAGE} (${errorText(error)})` };
  }
  const context = chord.BACKGROUND_CONTEXT;
  let storage: DreamViewStorage;
  try {
    storage = await jsonl.openNodeJsonlStorage(directory, context, { readOnly: true });
  } catch (error) {
    if (sharedProgress !== undefined) return { ok: true, data: sharedOnlyData() };
    return { ok: false, message: `Could not read durable dream transcript: ${errorText(error)}` };
  }
  const builder: DreamViewDataBuilder = {
    name: basename(directory),
    directory,
    projectKeys: new Set<string>(),
    conversations: [],
    entries: [],
    documents: [],
    checkpoints: [],
    ...(sharedProgress === undefined ? {} : { progress: sharedProgress }),
  };
  if (sharedState !== undefined) builder.projectKeys.add(sharedState.projectKey);
  try {
    const conversations = await collectPages((cursor) =>
      storage.scanConversations({ order: "ascending" }, PAGE_LIMIT, cursor, context),
    );
    for (const conversation of conversations) {
      const id = numberValue(conversation.id);
      if (id === undefined) continue;
      const rawEntries = await collectPages((cursor) =>
        storage.scanEntries(
          { conversationId: id, order: "ascending" },
          PAGE_LIMIT,
          cursor,
          context,
        ),
      );
      builder.conversations.push({ id: String(id), entryCount: rawEntries.length });
      for (const rawEntry of rawEntries) {
        try {
          builder.entries.push(toDreamViewEntry(rawEntry));
        } catch (error) {
          builder.entries.push({
            id: rawEntry.id === undefined ? "?" : String(rawEntry.id),
            kind: typeof rawEntry.kind === "string" ? rawEntry.kind : "unknown",
            text: `Unreadable entry: ${errorText(error)}`,
            messages: [],
          });
        }
      }
    }
    options.onPartial?.(toProjectData(builder));
    const documentRecords = await collectPages((cursor) =>
      storage.scanDocuments(
        { scope: { kind: "session" }, at: "current" },
        PAGE_LIMIT,
        cursor,
        context,
      ),
    );
    for (const record of documentRecords) {
      const id = record.id === undefined ? "?" : String(record.id);
      const kind = typeof record.kind === "string" ? record.kind : "unknown";
      builder.documents.push({ id, kind });
      if (kind !== RUNTIME_DOCUMENT_KIND || record.id === undefined) continue;
      const stored = await storage.document(record.id, "current", context);
      const value = stored?.value;
      const progress = isRecord(value) ? parseProgress(value.progress) : undefined;
      if (progress !== undefined && sharedProgress === undefined) builder.progress = progress;
      if (!isRecord(value)) continue;
      if (isRecord(value.projects)) {
        for (const key of Object.keys(value.projects)) builder.projectKeys.add(key);
      }
      if (isRecord(value.checkpoints)) {
        for (const [key, raw] of Object.entries(value.checkpoints)) {
          builder.checkpoints.push(parseCheckpoint(key, raw));
        }
      }
      options.onPartial?.(toProjectData(builder));
    }
    return { ok: true, data: toProjectData(builder) };
  } catch (error) {
    if (
      sharedProgress !== undefined &&
      builder.conversations.length === 0 &&
      builder.entries.length === 0 &&
      builder.documents.length === 0 &&
      builder.checkpoints.length === 0
    ) {
      return { ok: true, data: toProjectData(builder) };
    }
    return {
      ok: false,
      message: `Could not read durable dream transcript: ${errorText(error)}`,
      // Hand back what was read only when it holds something to show.
      ...(builder.conversations.length === 0 &&
      builder.entries.length === 0 &&
      builder.documents.length === 0 &&
      builder.checkpoints.length === 0 &&
      builder.progress === undefined
        ? {}
        : { partial: toProjectData(builder) }),
    };
  } finally {
    await storage.close(context).catch(() => undefined);
  }
}

export interface DreamJournalLoadOptions {
  readonly loader?: DreamViewModuleLoader;
}

/** Read the latest dream journal for a project from the durable runtime document. */
export async function loadDurableDreamJournal(
  dataDir: string,
  projectKey: string,
  options: DreamJournalLoadOptions = {},
): Promise<DreamJournalEntry | undefined> {
  const loader = options.loader ?? defaultLoader;
  let jsonl: JsonlModuleLike;
  let chord: ChordContextModuleLike;
  try {
    jsonl = await loadModule<JsonlModuleLike>(loader, DURABLE_JSONL_MODULE);
    chord = await loadModule<ChordContextModuleLike>(loader, CHORD_CONTEXT_MODULE);
  } catch {
    return undefined;
  }
  const context = chord.BACKGROUND_CONTEXT;
  const directory = join(dataDir, DREAM_DURABLE_DIR, encodeProjectKey(projectKey));
  let storage: DreamViewStorage;
  try {
    storage = await jsonl.openNodeJsonlStorage(directory, context, { readOnly: true });
  } catch {
    return undefined;
  }
  try {
    const records = await collectPages((cursor) =>
      storage.scanDocuments(
        { scope: { kind: "session" }, at: "current" },
        PAGE_LIMIT,
        cursor,
        context,
      ),
    );
    for (const record of records) {
      if (record.kind !== RUNTIME_DOCUMENT_KIND || record.id === undefined) continue;
      const stored = await storage.document(record.id, "current", context);
      const value = stored?.value;
      if (!isRecord(value) || !isRecord(value.journal)) continue;
      const raw = value.journal[projectKey];
      if (raw === undefined) continue;
      const journal = normalizeDreamJournal(raw, projectKey);
      if (journal !== undefined) return journal;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    await storage.close(context).catch(() => undefined);
  }
}
