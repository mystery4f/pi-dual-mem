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
import { copyFile, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { DomainDefinition } from "./config.js";
import { firstSentence, parseEntryFile, slugForName } from "./entry-file.js";
import { EntryStore } from "./entry-store.js";
import { atomicWrite } from "./file-lock.js";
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

export interface DomainLegacyLayout {
  /** Legacy project directory (`<dataDir>/projects/<encoded>`). */
  readonly projectsDir: string;
  /** Project self-domain directory (`<dataDir>/domains/self/<encoded>`). */
  readonly selfDomainDir: string;
  /** Legacy line-based MEMORY.md inside the self-domain directory. */
  readonly memoPath: string;
}

export interface DomainLibraries {
  readonly self: EntryStore;
  /** Active shared stores; names without a definition are skipped. */
  readonly shared: readonly { readonly name: string; readonly store: EntryStore }[];
  readonly legacy: DomainLegacyLayout;
}

export class DomainLayout {
  private options: DomainLayoutOptions;
  private readonly cache = new Map<string, Promise<ResolvedDomains>>();

  constructor(options: DomainLayoutOptions) {
    this.options = options;
  }

  /** Configured data directory; shared with the usage sidecar lookup. */
  get dataDir(): string {
    return this.options.dataDir;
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

  private entryStore(dir: string): EntryStore {
    return new EntryStore({
      dir,
      bodyLimit: this.options.bodyLimit,
      descriptionLimit: this.options.descriptionLimit,
      indexLimit: this.options.indexLimit,
    });
  }

  /** Store for one shared domain by name, whether or not it is active here. */
  sharedStore(name: string): EntryStore {
    return this.entryStore(join(this.options.dataDir, "domains", "shared", name, "entries"));
  }

  /** One domain definition by name, for injection descriptions and tools. */
  definedDomain(name: string): DomainDefinition | undefined {
    return this.options.definedDomains[name];
  }

  /** Paths of the legacy project layout and its converted self domain for one project key. */
  legacyLayout(projectKey: string): DomainLegacyLayout {
    const encoded = encodeProjectKey(projectKey);
    const selfDomainDir = join(this.options.dataDir, "domains", "self", encoded);
    return {
      projectsDir: join(this.options.dataDir, "projects", encoded),
      selfDomainDir,
      memoPath: join(selfDomainDir, "MEMORY.md"),
    };
  }

  /**
   * Read-only library stores for one project key, in the same order and with
   * the same limits resolve() uses. Never resolves a workspace and never runs
   * legacy migration, so diagnostics can inspect a layout without writing.
   */
  librariesFor(projectKey: string): DomainLibraries {
    const legacy = this.legacyLayout(projectKey);
    return {
      self: this.entryStore(join(legacy.selfDomainDir, "entries")),
      shared: this.activeSharedLibraries(),
      legacy,
    };
  }

  private activeSharedLibraries(warnings?: string[]): { name: string; store: EntryStore }[] {
    const shared: { name: string; store: EntryStore }[] = [];
    for (const name of this.options.activeDomains) {
      if (!(name in this.options.definedDomains)) {
        warnings?.push(
          `Domain "${name}" is active but not defined in pi-dual-mem.domainDefinitions; it is skipped.`,
        );
        continue;
      }
      shared.push({ name, store: this.sharedStore(name) });
    }
    return shared;
  }

  private async resolveUncached(cwd: string): Promise<ResolvedDomains> {
    const warnings: string[] = [];
    const identity = await resolveProjectIdentity(cwd);
    const key = resolveProjectKey(identity.key, this.options.keyOptions);
    const legacy = this.legacyLayout(key);
    await migrateLegacyProject(legacy.projectsDir, legacy.selfDomainDir, warnings);
    const self = this.entryStore(join(legacy.selfDomainDir, "entries"));
    const shared = this.activeSharedLibraries(warnings);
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
      await convertLegacyMemoryFile(memoryPath, join(selfDomainDir, "entries"), warnings);
    }
  }
}

/**
 * Convert one line-based MEMORY.md into entry files next to it, then keep the
 * original as MEMORY.md.bak. Each list line becomes one entry: the type is
 * the original category, the name is the first sentence (cut at 120), the
 * whole line (content part) becomes the body. Re-running after an interruption
 * skips entries already written with the same name, type and body.
 */
export async function convertLegacyMemoryFile(
  memoryPath: string,
  entriesDir: string,
  warnings: string[],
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
    let alreadyPresent = false;
    while (await pathExists(file)) {
      let existingRaw: string | undefined;
      try {
        existingRaw = await readFile(file, "utf8");
      } catch {
        existingRaw = undefined;
      }
      if (existingRaw !== undefined) {
        const existing = parseEntryFile(existingRaw, file);
        if (
          "entry" in existing &&
          existing.entry.name === name &&
          existing.entry.type === type &&
          existing.entry.body === entry.content
        ) {
          alreadyPresent = true;
          break;
        }
      }
      attempt += 1;
      file = join(entriesDir, `${slug}-${attempt}.md`);
    }
    if (alreadyPresent) continue;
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
      await atomicWrite(file, text);
    } catch (error) {
      throw new MemoryUnavailableError(file, error);
    }
  }
  const backupPath = `${memoryPath}.bak`;
  try {
    await copyFile(memoryPath, backupPath);
    await rm(memoryPath, { force: true });
    warnings.push(
      `Converted ${parsed.entries.length} line entries of ${memoryPath} into ${entriesDir}; the original was kept as MEMORY.md.bak.`,
    );
  } catch (error) {
    throw new MemoryUnavailableError(memoryPath, error);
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
