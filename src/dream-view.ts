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
import { type DreamJournalEntry, normalizeDreamJournal } from "./dream-journal.js";
import { type DreamRunMode, dreamModeStorageKey, dreamModeStorageLabel } from "./dream-mode.js";
import type { DreamProgressBase } from "./dream-run.js";
import { DreamProjectStateStore } from "./dream-state.js";
import {
  isRecord,
  numberValue,
  parseCheckpoint,
  parseProgress,
  type RawEntryRecord,
  stateToViewProgress,
  toDreamViewEntry,
  toProjectData,
} from "./dream-view-projection.js";
import { errorText } from "./errors.js";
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
export interface DreamViewProgress extends Omit<DreamProgressBase, "stage"> {
  readonly outcome?: string;
  readonly stage?: string;
  readonly updatedAt?: string;
  readonly finishedAt?: string;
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
export interface DreamViewDataBuilder {
  readonly name: string;
  readonly directory: string;
  readonly projectKeys: Set<string>;
  readonly conversations: DreamViewConversationSummary[];
  readonly entries: DreamViewEntry[];
  readonly documents: DreamViewDocumentSummary[];
  readonly checkpoints: DreamViewCheckpoint[];
  progress?: DreamViewProgress;
}

interface RawPage<T> {
  readonly items?: readonly T[];
  readonly next?: unknown;
}

interface RawConversationRecord {
  readonly id?: unknown;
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

function isMissingDirectory(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT"
  );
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
  if (sharedState !== undefined)
    builder.projectKeys.add(dreamModeStorageLabel(sharedState.projectKey));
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
        for (const key of Object.keys(value.projects))
          builder.projectKeys.add(dreamModeStorageLabel(key));
      }
      if (isRecord(value.checkpoints)) {
        for (const [key, raw] of Object.entries(value.checkpoints)) {
          builder.checkpoints.push(parseCheckpoint(dreamModeStorageLabel(key), raw));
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
  readonly mode?: DreamRunMode;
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
    let best: DreamJournalEntry | undefined;
    let bestAt = "";
    for (const record of records) {
      if (record.kind !== RUNTIME_DOCUMENT_KIND || record.id === undefined) continue;
      const stored = await storage.document(record.id, "current", context);
      const value = stored?.value;
      if (!isRecord(value) || !isRecord(value.journal)) continue;
      const keys =
        options.mode === undefined
          ? [projectKey, dreamModeStorageKey(projectKey, "light")]
          : [dreamModeStorageKey(projectKey, options.mode)];
      for (const key of keys) {
        const raw = value.journal[key];
        if (raw === undefined) continue;
        const journal = normalizeDreamJournal(raw, projectKey);
        if (journal === undefined) continue;
        const at = journal.lastRun?.at ?? journal.updatedAt;
        if (best === undefined || at > bestAt) {
          best = journal;
          bestAt = at;
        }
      }
    }
    return best;
  } catch {
    return undefined;
  } finally {
    await storage.close(context).catch(() => undefined);
  }
}
