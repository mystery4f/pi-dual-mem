/**
 * Domain store resolution: which entry libraries the current project reads.
 * The self domain lives at `domains/self/<encoded project key>/entries/`; a
 * shared domain at `domains/shared/<name>/entries/`. On first resolution a
 * legacy `projects/<encoded key>/MEMORY.md` directory is renamed to the self
 * domain directory and its line-based entries are mechanically converted into
 * entry files (ADR-0015, ADR-0016). The conversion is automatic, idempotent
 * and repeatable: it runs only when the legacy layout is still present.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { DomainDefinition } from "./config.js";
import { firstSentence, slugForName } from "./entry-file.js";
import { backupRootFor, EntryStore } from "./entry-store.js";
import { isMemoryCategory, normalizeLineEndings, parseMemory, stripBom } from "./memory.js";
import {
  encodeProjectKey,
  type ProjectIdentity,
  type ProjectKeyOptions,
  resolveProjectIdentity,
  resolveProjectKey,
} from "./project-key.js";
import { MemoryUnavailableError } from "./store.js";

export interface DomainLayoutOptions {
  readonly dataDir: string;
  readonly bodyLimit: number;
  readonly descriptionLimit: number;
  readonly indexLimit: number;
  readonly keyOptions: ProjectKeyOptions;
  /** Ordered shared-domain activation list; the self domain is always active. */
  readonly activeDomains: readonly string[];
  /** Defined shared domains, used to skip activation of unknown names. */
  readonly definedDomains: Readonly<Record<string, DomainDefinition>>;
}

export interface ResolvedDomains {
  readonly identity: ProjectIdentity;
  readonly self: EntryStore;
  /** Shared stores in activation order; names without a definition are skipped. */
  readonly shared: { name: string; store: EntryStore }[];
  readonly warnings: readonly string[];
}

export class DomainLayout {
  private options: DomainLayoutOptions;
  private readonly cache = new Map<string, Promise<ResolvedDomains>>();

  constructor(options: DomainLayoutOptions) {
    this.options = options;
  }

  configure(options: DomainLayoutOptions): void {
    this.options = options;
    this.cache.clear();
  }

  clear(): void {
    this.cache.clear();
  }

  resolve(cwd: string): Promise<ResolvedDomains> {
    const cached = this.cache.get(cwd);
    if (cached) return cached;
    const pending = this.resolveUncached(cwd);
    this.cache.set(cwd, pending);
    return pending;
  }

  /** Store for one shared domain by name, whether or not it is active here. */
  sharedStore(name: string): EntryStore {
    return new EntryStore({
      dir: join(this.options.dataDir, "domains", "shared", name, "entries"),
      backupDir: join(backupRootFor(this.options.dataDir), "domains", "shared", name, "entries"),
      bodyLimit: this.options.bodyLimit,
      descriptionLimit: this.options.descriptionLimit,
      indexLimit: this.options.indexLimit,
    });
  }

  /** One domain definition by name, for injection descriptions and tools. */
  definedDomain(name: string): DomainDefinition | undefined {
    return this.options.definedDomains[name];
  }

  private async resolveUncached(cwd: string): Promise<ResolvedDomains> {
    const warnings: string[] = [];
    const identity = await resolveProjectIdentity(cwd);
    const key = resolveProjectKey(identity.key, this.options.keyOptions);
    const encoded = encodeProjectKey(key);
    const selfDir = join(this.options.dataDir, "domains", "self", encoded, "entries");
    await migrateLegacyProject(
      join(this.options.dataDir, "projects", encoded),
      join(this.options.dataDir, "domains", "self", encoded),
      warnings,
    );
    const self = new EntryStore({
      dir: selfDir,
      backupDir: join(backupRootFor(this.options.dataDir), "domains", "self", encoded, "entries"),
      bodyLimit: this.options.bodyLimit,
      descriptionLimit: this.options.descriptionLimit,
      indexLimit: this.options.indexLimit,
    });
    const shared: { name: string; store: EntryStore }[] = [];
    for (const name of this.options.activeDomains) {
      if (!(name in this.options.definedDomains)) {
        warnings.push(
          `Domain "${name}" is active but not defined in pi-dual-mem.domainDefinitions; it is skipped.`,
        );
        continue;
      }
      shared.push({ name, store: this.sharedStore(name) });
    }
    return { identity: { ...identity, key }, self, shared, warnings };
  }
}

/**
 * Move one legacy project directory into the self-domain layout and convert
 * its line-based MEMORY.md into entry files. Idempotent: the legacy rename
 * runs only while the old directory exists and the new one does not; a legacy
 * MEMORY.md is converted only while it exists next to a migrated directory.
 */
export async function migrateLegacyProject(
  legacyDir: string,
  selfDomainDir: string,
  warnings: string[],
): Promise<void> {
  const legacyExists = await pathExists(legacyDir);
  const selfExists = await pathExists(selfDomainDir);

  if (legacyExists && !selfExists) {
    try {
      await mkdir(join(selfDomainDir, ".."), { recursive: true });
      await rename(legacyDir, selfDomainDir);
      warnings.push(`Migrated legacy project memory ${legacyDir} to ${selfDomainDir}.`);
    } catch (error) {
      throw new MemoryUnavailableError(legacyDir, error);
    }
  } else if (legacyExists && selfExists) {
    warnings.push(
      `Legacy project memory ${legacyDir} still exists next to ${selfDomainDir}; the new directory is used and the old one is left untouched.`,
    );
  }

  // Conversion runs only for the file that just moved into place (the
  // self-domain directory now owns it). When the legacy directory still sits
  // next to an existing self-domain directory, the old file is left untouched.
  if (!legacyExists || !selfExists) {
    const memoryPath = join(selfDomainDir, "MEMORY.md");
    if (await pathExists(memoryPath)) {
      await convertLegacyMemoryFile(
        memoryPath,
        join(selfDomainDir, "entries"),
        warnings,
        join(
          backupRootFor(thisDataDir(selfDomainDir)),
          "domains",
          "self",
          basename(selfDomainDir),
          "entries",
        ),
      );
    }
  }
}

/**
 * Convert one line-based MEMORY.md into entry files next to it, then keep the
 * original as MEMORY.md.bak. Each list line becomes one entry: the type is
 * the original category, the name is the first sentence (cut at 120), the
 * whole line (content part) becomes the body. Idempotent through the `.bak`.
 */
export async function convertLegacyMemoryFile(
  memoryPath: string,
  entriesDir: string,
  warnings: string[],
  /** Where the pre-conversion copy lands; defaults to `<MEMORY.md>.bak` in place. */
  backupDir?: string,
): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(memoryPath, "utf8");
  } catch (error) {
    throw new MemoryUnavailableError(memoryPath, error);
  }
  const parsed = parseMemory(normalizeLineEndings(stripBom(raw)));
  const legacyDates = await readLegacyDates(`${memoryPath}.dates.json`);
  if (parsed.entries.length === 0) {
    // Nothing to convert; still leave the original in place untouched.
    return;
  }
  try {
    await mkdir(entriesDir, { recursive: true });
  } catch (error) {
    throw new MemoryUnavailableError(entriesDir, error);
  }
  for (const entry of parsed.entries) {
    const type = isMemoryCategory(entry.category) ? entry.category : "gotcha";
    const stamp = legacyDates.get(`${entry.category}\u0000${entry.content}`);
    const name = firstSentence(entry.content);
    const slug = slugForName(name);
    let file = join(entriesDir, `${slug}.md`);
    let attempt = 1;
    while (await pathExists(file)) {
      attempt += 1;
      file = join(entriesDir, `${slug}-${attempt}.md`);
    }
    const text = [
      "---",
      `name: ${name}`,
      `type: ${type}`,
      `created: ${entry.createdAt ?? stamp?.createdAt ?? new Date().toISOString()}`,
      `modified: ${entry.updatedAt ?? stamp?.updatedAt ?? new Date().toISOString()}`,
      "---",
      "",
      entry.content,
      "",
    ].join("\n");
    try {
      await writeFile(file, text, "utf8");
    } catch (error) {
      throw new MemoryUnavailableError(file, error);
    }
  }
  const backupPath =
    backupDir === undefined ? `${memoryPath}.bak` : join(backupDir, "MEMORY.md.bak");
  try {
    if (backupDir !== undefined) await mkdir(backupDir, { recursive: true });
    await copyFile(memoryPath, backupPath);
    await rm(memoryPath, { force: true });
    if (backupDir !== undefined) {
      await moveLegacyLeftovers(memoryPath, backupDir, dirname(backupDir), warnings);
    }
    warnings.push(
      `Converted ${parsed.entries.length} line entries of ${memoryPath} into ${entriesDir}; the original was kept as MEMORY.md.bak${backupDir === undefined ? "" : ` under ${backupDir}`}.`,
    );
  } catch (error) {
    throw new MemoryUnavailableError(memoryPath, error);
  }
}

/**
 * Move the rest of a converted legacy directory out of the live store: the
 * date sidecar and any dated `MEMORY.md.bak.*` copies go next to the converted
 * `MEMORY.md.bak`, the `notes/` directory goes one level up. The live store
 * keeps entry files only; nothing reads the moved files afterwards.
 */
async function moveLegacyLeftovers(
  memoryPath: string,
  backupDir: string,
  notesBackupDir: string,
  warnings: string[],
): Promise<void> {
  const dir = dirname(memoryPath);
  const files = [
    { name: `${basename(memoryPath)}.dates.json`, target: join(backupDir, "MEMORY.md.dates.json") },
  ];
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    names = [];
  }
  for (const name of names) {
    if (name.startsWith(`${basename(memoryPath)}.bak.`)) {
      files.push({ name, target: join(backupDir, name) });
    }
  }
  const notesDir = join(dir, "notes");
  if (await pathExists(notesDir)) {
    try {
      await mkdir(notesBackupDir, { recursive: true });
      await rename(notesDir, join(notesBackupDir, "notes"));
      warnings.push(`Moved legacy notes ${notesDir} to ${join(notesBackupDir, "notes")}.`);
    } catch (error) {
      warnings.push(
        `Could not move legacy notes ${notesDir}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  for (const file of files) {
    if (!(await pathExists(join(dir, file.name)))) continue;
    try {
      await rename(join(dir, file.name), file.target);
    } catch (error) {
      warnings.push(
        `Could not move legacy file ${file.name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/**
 * Read a v2 date sidecar (`<file>.dates.json`): a map keyed by
 * `category<U+0000>content`, the format the retired dates module wrote.
 * Missing, unreadable or malformed files yield an empty map; a stale sidecar
 * must never block the conversion.
 */
async function readLegacyDates(
  filePath: string,
): Promise<Map<string, { createdAt: string; updatedAt: string }>> {
  const dates = new Map<string, { createdAt: string; updatedAt: string }>();
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch {
    return dates;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return dates;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return dates;
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "object" || value === null) continue;
    const record = value as { createdAt?: unknown; updatedAt?: unknown };
    if (typeof record.createdAt !== "string" || typeof record.updatedAt !== "string") continue;
    dates.set(key, { createdAt: record.createdAt, updatedAt: record.updatedAt });
  }
  return dates;
}

/** `<dataDir>/domains/self/<key>` -> `<dataDir>`; keeps migration backups in the sibling tree. */
function thisDataDir(selfDomainDir: string): string {
  return dirname(dirname(dirname(selfDomainDir)));
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Read one directory's entry file names; used by maintenance commands. */
export async function listEntryFiles(dir: string): Promise<string[]> {
  try {
    const names = await readdir(dir);
    return names.filter((name) => name.endsWith(".md") && !name.endsWith(".md.bak")).sort();
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return [];
    throw new MemoryUnavailableError(dir, error);
  }
}
