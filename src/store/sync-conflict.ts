/**
 * Syncthing conflict copies: file-name parsing, directory scanning and the one
 * generic merge routine every store feeds with its own comparator.
 *
 * A copy is named `<original>.sync-conflict-YYYYMMDD-HHMMSS-<host>.<ext>`
 * next to the file Syncthing could not reconcile. The merge protocol has three
 * verdicts: `identical` deletes the copy, `merged` writes the chosen record
 * back to the canonical name and deletes the copy, and `conflict` touches
 * neither file so the store can surface it as an explicit conflict state.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { atomicWrite } from "../file-lock.js";

const CONFLICT_PATTERN = /^(.+)\.sync-conflict-(\d{8})-(\d{6})-(.+)\.(json|md)$/;

export interface ConflictNameParts {
  /** Canonical file name the copy belongs to, extension included. */
  readonly originalName: string;
  /** Copy timestamp in the local clock of the writing machine, `YYYY-MM-DDTHH:MM:SS`. */
  readonly at: string;
  /** Device or host slug Syncthing appended to the copy name. */
  readonly host: string;
}

/** Parse a Syncthing conflict copy name; undefined for any other file name. */
export function parseConflictName(name: string): ConflictNameParts | undefined {
  const match = CONFLICT_PATTERN.exec(name);
  if (match === null) return undefined;
  const base = match[1];
  const date = match[2];
  const time = match[3];
  const host = match[4];
  const ext = match[5];
  if (base === undefined || date === undefined || time === undefined) return undefined;
  if (host === undefined || host === "" || ext === undefined) return undefined;
  const at = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}`;
  return { originalName: `${base}.${ext}`, at, host };
}

/**
 * Whether a store file name is a Syncthing conflict copy of a `.json` or `.md`
 * record and must stay out of the canonical listing.
 */
export function isConflictCopyName(name: string): boolean {
  return parseConflictName(name) !== undefined;
}

export interface ConflictCopy extends ConflictNameParts {
  /** Copy file name as it sits in the directory. */
  readonly name: string;
  /** Full path of the copy. */
  readonly path: string;
}

export interface ConflictGroup {
  readonly originalName: string;
  readonly originalPath: string;
  readonly copies: readonly ConflictCopy[];
}

function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : "";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Group every conflict copy in `dir` whose canonical file has `ext` (for
 * example `.json` or `.md`) under that canonical file's name. A missing
 * directory is an empty scan.
 */
export async function scanConflictCopies(dir: string, ext: string): Promise<ConflictGroup[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).sort();
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  const groups = new Map<string, ConflictCopy[]>();
  for (const name of names) {
    const parts = parseConflictName(name);
    if (parts === undefined) continue;
    if (!parts.originalName.endsWith(ext)) continue;
    const copy: ConflictCopy = { ...parts, name, path: join(dir, name) };
    const list = groups.get(parts.originalName) ?? [];
    list.push(copy);
    groups.set(parts.originalName, list);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([originalName, copies]) => ({
      originalName,
      originalPath: join(dir, originalName),
      copies: copies.sort((left, right) => left.name.localeCompare(right.name)),
    }));
}

/** Verdict for one conflict copy against the canonical record. */
export type ConflictVerdict<T> =
  | { readonly kind: "identical" }
  | { readonly kind: "merged"; readonly record: T }
  | { readonly kind: "conflict"; readonly reason: string };

/** Record adapter a store supplies: parse, compare and serialize its own shape. */
export interface ConflictRecordCodec<T> {
  /** Parse one file's text; undefined when the file does not hold a valid record. */
  readonly parse: (text: string) => T | undefined;
  /** Compare a copy with the canonical record (`undefined` when the canonical file is absent). */
  readonly compare: (canonical: T | undefined, copy: T, copyName: string) => ConflictVerdict<T>;
  /** File text written back to the canonical path when a copy is merged. */
  readonly serialize: (record: T) => string;
}

export interface ConflictFailure {
  readonly path: string;
  readonly reason: string;
}

export interface ConflictMergeReport {
  /** Copy file names deleted after an `identical` or `merged` verdict. */
  readonly merged: readonly string[];
  /** Groups that still hold at least one unresolved copy. */
  readonly conflicts: readonly ConflictGroup[];
  /** Files left untouched because reading, writing or deleting failed. */
  readonly failed: readonly ConflictFailure[];
}

type RecordRead<T> =
  | { readonly state: "absent" }
  | { readonly state: "ok"; readonly record: T }
  | { readonly state: "failed"; readonly reason: string };

async function readRecord<T>(path: string, codec: ConflictRecordCodec<T>): Promise<RecordRead<T>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { state: "absent" };
    return { state: "failed", reason: errorMessage(error) };
  }
  const record = codec.parse(text);
  if (record === undefined) return { state: "failed", reason: "Unreadable record" };
  return { state: "ok", record };
}

/**
 * Merge every conflict copy in `dir` into its canonical file. `identical`
 * copies are deleted; `merged` verdicts write the returned record to the
 * canonical path first and delete the copy afterwards; `conflict` copies stay
 * next to the canonical file. A failed read, write or delete leaves both files
 * untouched and reports the path so the caller can surface it.
 */
export async function mergeConflictCopies<T>(
  dir: string,
  ext: string,
  codec: ConflictRecordCodec<T>,
): Promise<ConflictMergeReport> {
  const groups = await scanConflictCopies(dir, ext);
  const merged: string[] = [];
  const conflicts: ConflictGroup[] = [];
  const failed: ConflictFailure[] = [];
  for (const group of groups) {
    const canonical = await readRecord(group.originalPath, codec);
    if (canonical.state === "failed") {
      failed.push({ path: group.originalPath, reason: canonical.reason });
      continue;
    }
    let current: T | undefined = canonical.state === "ok" ? canonical.record : undefined;
    const remaining: ConflictCopy[] = [];
    for (const copy of group.copies) {
      const read = await readRecord(copy.path, codec);
      if (read.state === "absent") continue;
      if (read.state === "failed") {
        failed.push({ path: copy.path, reason: read.reason });
        remaining.push(copy);
        continue;
      }
      const verdict = codec.compare(current, read.record, copy.name);
      if (verdict.kind === "conflict") {
        remaining.push(copy);
        continue;
      }
      if (verdict.kind === "merged") {
        try {
          await atomicWrite(group.originalPath, codec.serialize(verdict.record));
          current = verdict.record;
        } catch (error) {
          failed.push({ path: group.originalPath, reason: errorMessage(error) });
          remaining.push(copy);
          continue;
        }
      }
      try {
        await rm(copy.path, { force: true });
        merged.push(copy.name);
      } catch (error) {
        failed.push({ path: copy.path, reason: errorMessage(error) });
        remaining.push(copy);
      }
    }
    if (remaining.length > 0) conflicts.push({ ...group, copies: remaining });
  }
  return { merged, conflicts, failed };
}

/** Stable JSON text with sorted object keys, for record equality checks. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

/** Whether two parsed records hold the same content, independent of key order. */
export function sameRecord(left: unknown, right: unknown): boolean {
  return stableStringify(left) === stableStringify(right);
}
