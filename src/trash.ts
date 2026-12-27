/**
 * Entry-library trash (ADR-0111): deleting an entry moves its file, bytes
 * unchanged, into the sibling `trash/` directory of its entries directory.
 * Trash is never injected or searched; listing, restoring and purging are
 * explicit operations. Restore is atomic and refuses to overwrite an entry
 * that already exists in `entries/`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { link, mkdir, readdir, readFile, rename, rm, rmdir, stat, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parseEntryFile } from "./entry-file.js";
import { errorCode } from "./errors.js";
import { failure, type MemoryResult, withLock } from "./store.js";

const TRASH_FILE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-(.+\.md)$/;

/** Trash directory belonging to one entry library (`<library-root>/trash`). */
export function trashDirFor(entriesDir: string): string {
  return join(dirname(entriesDir), "trash");
}

function trashStamp(date: Date): string {
  return date.toISOString().replaceAll(":", "-").replaceAll(".", "-");
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

/** Sorted file names currently in one library's trash directory. */
export async function listTrash(entriesDir: string): Promise<string[]> {
  const dir = trashDirFor(entriesDir);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  return names.filter((name) => name.endsWith(".md") && !name.endsWith(".md.bak")).sort();
}

function stripTrashStamp(name: string): string {
  const match = TRASH_FILE_PATTERN.exec(name);
  return match?.[1] ?? name;
}

/**
 * Move one entry file to its library's trash directory as
 * `<UTC timestamp>-<original file name>`. Returns the trash file path.
 */
export async function moveEntryToTrash(
  entriesDir: string,
  sourceFile: string,
  now: Date = new Date(),
): Promise<string> {
  const dir = trashDirFor(entriesDir);
  await mkdir(dir, { recursive: true });
  const base = basename(sourceFile);
  let trashPath = "";
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    const candidate = join(dir, `${trashStamp(new Date(now.getTime() + attempt))}-${base}`);
    if (!(await exists(candidate))) {
      trashPath = candidate;
      break;
    }
  }
  if (trashPath === "") throw new Error(`No free trash file name for ${base} in ${dir}`);
  await rename(sourceFile, trashPath);
  return trashPath;
}

export interface TrashRestoreOutcome {
  /** Restored entry file under `entries/`. */
  readonly file: string;
  /** Trash file that was moved back. */
  readonly trashFile: string;
  /** Entry name when the trashed file parses, for display. */
  readonly name?: string;
  readonly message: string;
}

/**
 * Move one trashed file back into `entries/`. Refuses an entry file that
 * already exists at the target path and leaves the trashed file untouched.
 */
export async function restoreTrash(
  entriesDir: string,
  file: string,
): Promise<MemoryResult<TrashRestoreOutcome>> {
  const trashDir = trashDirFor(entriesDir);
  const trashRoot = resolve(trashDir);
  const candidate = isAbsolute(file) ? resolve(file) : resolve(trashDir, file);
  if (dirname(candidate) !== trashRoot) {
    return failure("E_INVALID", `Trash file must live directly under ${trashDir}: ${file}`);
  }
  const trashFile = basename(candidate);
  let raw: string;
  try {
    const info = await stat(candidate);
    if (!info.isFile()) {
      return failure("E_NO_MATCH", `No trashed file named "${trashFile}" exists.`);
    }
    raw = await readFile(candidate, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return failure("E_NO_MATCH", `No trashed file named "${trashFile}" exists.`);
    }
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `Could not read trashed file ${candidate}: ${String(error)}`,
    );
  }
  const targetName = stripTrashStamp(trashFile);
  const target = join(entriesDir, targetName);
  const restoreLocked = async (): Promise<MemoryResult<void>> => {
    await mkdir(entriesDir, { recursive: true });
    try {
      await link(candidate, target);
    } catch (error) {
      if (errorCode(error) === "EEXIST") {
        return failure(
          "E_CONFLICT",
          `Cannot restore "${trashFile}": ${target} already exists. The trashed file was left untouched.`,
        );
      }
      return failure("E_MEMORY_UNAVAILABLE", `Could not restore ${candidate}: ${String(error)}`);
    }
    try {
      await unlink(candidate);
    } catch (error) {
      await unlink(target).catch(() => undefined);
      return failure("E_MEMORY_UNAVAILABLE", `Could not restore ${candidate}: ${String(error)}`);
    }
    return { ok: true, value: undefined };
  };
  let outcome: MemoryResult<void>;
  try {
    outcome = await withLock(`${entriesDir}.lock`, restoreLocked);
  } catch (error) {
    return failure("E_MEMORY_UNAVAILABLE", `Could not restore ${candidate}: ${String(error)}`);
  }
  if (!outcome.ok) return outcome;
  const parsed = parseEntryFile(raw, trashFile);
  const name = "entry" in parsed ? parsed.entry.name : undefined;
  const message = `Restored ${name === undefined ? targetName : `"${name}"`} to ${entriesDir} from ${trashFile}. The change takes effect in a new session or after compaction.`;
  return {
    ok: true,
    value: {
      file: target,
      trashFile: candidate,
      ...(name === undefined ? {} : { name }),
      message,
    },
  };
}

export interface TrashPurgeOutcome {
  /** Number of files removed from the trash directory. */
  readonly removed: number;
}

/** Permanently remove every file in one library's trash directory. */
export async function purgeTrash(entriesDir: string): Promise<MemoryResult<TrashPurgeOutcome>> {
  const dir = trashDirFor(entriesDir);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { ok: true, value: { removed: 0 } };
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `Could not read trash directory ${dir}: ${String(error)}`,
    );
  }
  let removed = 0;
  try {
    for (const name of names) {
      if (!TRASH_FILE_PATTERN.test(name)) continue;
      await rm(join(dir, name), { force: true });
      removed += 1;
    }
    // Remove the now-empty directory; leave it in place if any non-trash file remains.
    await rmdir(dir).catch(() => undefined);
  } catch (error) {
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `Could not purge trash directory ${dir}: ${String(error)}`,
    );
  }
  return { ok: true, value: { removed } };
}
