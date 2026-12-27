/**
 * Read-only `/dual-mem search`: searches the global library, every active
 * shared domain of this project and the current project's self domain with
 * the same lexical ranking and snippet as `dual_mem_list_memories`, without
 * writing any file, taking locks or calling a model/provider.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { DualMemConfig } from "./config.js";
import { defaultDescription } from "./entry-file.js";
import { EntryStore } from "./entry-store.js";
import { errorText } from "./errors.js";
import { type IndexedEntry, openLocalIndex } from "./local-index.js";
import { encodeProjectKey } from "./project-key.js";
import {
  buildSearchIdf,
  matchSearchFields,
  prepareSearchFields,
  type SearchFields,
  type SearchMatchField,
  searchTerms,
} from "./search.js";
/** Fixed number of hits shown by `/dual-mem search` before truncation. */
export const SEARCH_RESULT_LIMIT = 5;

export interface MemorySearchHit {
  /** `global`, `self`, or an active shared domain name. */
  readonly library: string;
  readonly name: string;
  readonly type: string;
  readonly description: string;
  readonly fields: readonly SearchMatchField[];
  readonly snippet?: string;
  readonly score: number;
}

export interface MemorySearchLibraryReport {
  readonly location: string;
  readonly entries: number;
  readonly matched: number;
  readonly error?: string;
}

export interface MemorySearchResult {
  /** False when the search could not run or at least one library failed to read. */
  readonly ok: boolean;
  readonly query: string;
  readonly terms: readonly string[];
  readonly limit: number;
  readonly hits: readonly MemorySearchHit[];
  readonly totalMatches: number;
  readonly truncated: boolean;
  readonly libraries: readonly MemorySearchLibraryReport[];
  readonly errors: readonly string[];
}

export interface MemorySearchOptions {
  readonly config: DualMemConfig;
  readonly projectKey: string;
  /** Effective shared-domain list for this session (already resolved). */
  readonly activeDomains: readonly string[];
  readonly query: string;
  readonly limit?: number;
  /**
   * Pre-tokenized query terms (for example from the opt-in recall layer after
   * its own stopword filtering). When absent the query is tokenized here.
   */
  readonly terms?: readonly string[];
}

interface PreparedEntry {
  readonly entry: {
    readonly name: string;
    readonly type: string;
    readonly description?: string;
    readonly body: string;
  };
  readonly description: string;
  readonly fields: SearchFields;
  readonly order: number;
}

interface CandidateHit {
  readonly hit: MemorySearchHit;
  readonly libraryIndex: number;
  readonly order: number;
}

interface LibraryTarget {
  readonly location: string;
  readonly dir: string;
}

function failedResult(query: string, limit: number, errors: readonly string[]): MemorySearchResult {
  return {
    ok: false,
    query,
    terms: [],
    limit,
    hits: [],
    totalMatches: 0,
    truncated: false,
    libraries: [],
    errors,
  };
}

function searchLibraries(
  config: DualMemConfig,
  projectKey: string,
  activeDomains: readonly string[],
): LibraryTarget[] {
  const dataDir = config.dataDir;
  const targets: LibraryTarget[] = [
    { location: "profile", dir: join(dataDir, "profile", "entries") },
    { location: "global", dir: join(dataDir, "global", "entries") },
  ];
  for (const name of activeDomains) {
    if (!(name in config.domainDefinitions)) continue;
    targets.push({ location: name, dir: join(dataDir, "domains", "shared", name, "entries") });
  }
  targets.push({
    location: "self",
    dir: join(dataDir, "domains", "self", encodeProjectKey(projectKey), "entries"),
  });
  return targets;
}

/** Search all libraries in scope, read-only. Never creates or writes anything. */
export async function searchMemories(options: MemorySearchOptions): Promise<MemorySearchResult> {
  const query = options.query.trim();
  const limit = Math.max(1, Math.floor(options.limit ?? SEARCH_RESULT_LIMIT));
  const terms = options.terms === undefined ? searchTerms(query) : [...options.terms];
  if (terms.length === 0) {
    return failedResult(query, limit, [
      "A search query is required. Usage: /dual-mem search <query...>.",
    ]);
  }
  try {
    await readdir(options.config.dataDir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const reason =
      code === "ENOENT"
        ? `Memory data directory was not found: ${options.config.dataDir}.`
        : `Memory data directory is unreadable: ${options.config.dataDir} (${errorText(error)}).`;
    return failedResult(query, limit, [
      `${reason} Check "dataDir" in the pi-dual-mem config; search created nothing.`,
    ]);
  }

  const targets = searchLibraries(options.config, options.projectKey, options.activeDomains);
  const libraries: MemorySearchLibraryReport[] = [];
  const errors: string[] = [];
  const candidates: CandidateHit[] = [];

  const indexedEntries: {
    library: string;
    libraryIndex: number;
    order: number;
    prepared: PreparedEntry;
  }[] = [];
  for (const [libraryIndex, target] of targets.entries()) {
    const store = new EntryStore({
      dir: target.dir,
      bodyLimit: options.config.entryBodyCharLimit,
      descriptionLimit: options.config.descriptionCharLimit,
      indexLimit: options.config.indexCharLimit,
    });
    let prepared: PreparedEntry[];
    let entryCount: number;
    try {
      const state = await store.read();
      entryCount = state.entries.length;
      prepared = [];
      let order = 0;
      for (const entry of state.entries) {
        order += 1;
        const description =
          entry.description ?? defaultDescription(entry.body, options.config.descriptionCharLimit);
        prepared.push({
          entry,
          description,
          fields: prepareSearchFields(entry.name, description, entry.body),
          order,
        });
      }
    } catch (error) {
      const message = `Cannot read ${target.location} library at ${target.dir}: ${errorText(error)}`;
      errors.push(message);
      libraries.push({ location: target.location, entries: 0, matched: 0, error: message });
      continue;
    }
    const idf = buildSearchIdf(prepared, terms);
    for (const item of prepared) {
      indexedEntries.push({
        library: target.location,
        libraryIndex,
        order: item.order,
        prepared: item,
      });
    }
    let matched = 0;
    for (const item of prepared) {
      const result = matchSearchFields(item.fields, item.entry.body, terms, idf);
      if (result === undefined) continue;
      matched += 1;
      candidates.push({
        libraryIndex,
        order: item.order,
        hit: {
          library: target.location,
          name: item.entry.name,
          type: item.entry.type,
          description: item.description,
          fields: result.fields,
          ...(result.snippet === undefined ? {} : { snippet: result.snippet }),
          score: result.score,
        },
      });
    }
    libraries.push({ location: target.location, entries: entryCount, matched });
  }

  const localIndex = openLocalIndex(options.config.dataDir);
  if (localIndex !== undefined) {
    try {
      const inputs: IndexedEntry[] = indexedEntries.map(({ library, prepared }) => ({
        id: `${library}:${prepared.entry.name}`,
        library,
        domain: library === "profile" || library === "global" || library === "self" ? "" : library,
        scope: library === "profile" ? "profile" : library === "global" ? "global" : "domain",
        name: prepared.entry.name,
        description: prepared.description,
        body: prepared.entry.body,
        path: `${library}/${prepared.entry.name}`,
        updatedAt: prepared.order,
      }));
      localIndex.sync(inputs);
      const indexedHits = localIndex.search(
        query,
        { libraries: targets.map((target) => target.location) },
        Number.MAX_SAFE_INTEGER,
      );
      if (indexedHits.length > 0) {
        const hitIds = new Set(indexedHits.map((hit) => hit.id));
        const filtered = candidates.filter((candidate) =>
          hitIds.has(`${candidate.hit.library}:${candidate.hit.name}`),
        );
        if (filtered.length > 0) {
          candidates.length = 0;
          candidates.push(...filtered);
        }
      }
    } catch {
      // Index failures fall back to the in-memory lexical search below.
    } finally {
      localIndex.close();
    }
  }

  candidates.sort((left, right) => {
    if (right.hit.score !== left.hit.score) return right.hit.score - left.hit.score;
    if (left.libraryIndex !== right.libraryIndex) return left.libraryIndex - right.libraryIndex;
    return left.order - right.order;
  });
  const totalMatches = candidates.length;
  const hits = candidates.slice(0, limit).map((candidate) => candidate.hit);
  return {
    ok: errors.length === 0,
    query,
    terms,
    limit,
    hits,
    totalMatches,
    truncated: totalMatches > limit,
    libraries,
    errors,
  };
}

/** Format a search result as plain user-readable text (never raw JSON). */
export function formatMemorySearchReport(result: MemorySearchResult): string {
  const lines: string[] = [];
  for (const error of result.errors) lines.push(`Search problem: ${error}`);
  if (result.libraries.length === 0) {
    lines.push("Nothing was searched.");
    return lines.join("\n");
  }
  const scope = result.libraries.map((library) => library.location).join(", ");
  if (result.totalMatches === 0) {
    lines.push(`No entries matched "${result.query}" across ${scope}.`);
    return lines.join("\n");
  }
  if (result.truncated) {
    lines.push(
      `Showing top ${result.limit} of ${result.totalMatches} matches for "${result.query}" across ${scope}:`,
    );
  } else {
    lines.push(
      `${result.totalMatches} ${result.totalMatches === 1 ? "match" : "matches"} for "${result.query}" across ${scope}:`,
    );
  }
  for (const hit of result.hits) {
    lines.push(`- [${hit.library}] (${hit.type}) ${hit.name} — ${hit.description}`);
    const detail = `matched ${hit.fields.join(", ")}`;
    lines.push(hit.snippet === undefined ? `  ${detail}` : `  ${detail}: "${hit.snippet}"`);
  }
  return lines.join("\n");
}
