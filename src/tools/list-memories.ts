/**
 * `dual_mem_list_memories`: list memory entries in the global library and
 * active domains. Filters narrow by library, category, sort order, or a
 * tokenized, relevance-ranked text query across name, description, and body. Bodies stay out
 * of the listing unless `includeBody` is set; read one with `dual_mem_read`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { isAbsolute, relative } from "node:path";
import type { ExtensionContext, Theme, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { formatIndexCapacity } from "../capacity.js";
import {
  DEFAULT_DESCRIPTION_CHAR_LIMIT,
  DEFAULT_INDEX_CHAR_LIMIT,
  type DualMemConfig,
  type SemanticProviderConfig,
} from "../config.js";
import { displayMemoryPath } from "../display-path.js";
import type { DomainStores, MemoryLocation } from "../domain-stores.js";
import { defaultDescription, type EntryRecord } from "../entry-file.js";
import type { EntryStore } from "../entry-store.js";
import { formatDate } from "../format-date.js";
import { openLocalIndex } from "../local-index.js";
import { MEMORY_CATEGORIES, type MemoryCategory } from "../memory.js";
import {
  effectiveProvenance,
  type ProvenanceLevel,
  type ProvenanceStore,
  provenanceLabel,
} from "../provenance.js";
import {
  buildSearchIdf,
  matchSearchFields,
  prepareSearchFields,
  type SearchFields,
  type SearchMatchField,
  searchTerms,
} from "../search.js";
import {
  cosineSimilarity,
  createCommandSemanticProvider,
  entrySemanticText,
  SEMANTIC_MIN_SIMILARITY,
  type SemanticSearchProvider,
  semanticProviderSignature,
  semanticTextHash,
  validateSemanticVectors,
} from "../semantic-search.js";
import { MemoryCard } from "../ui/memory-card.js";
import type { UsageTracker } from "../usage.js";

const DEFAULT_LIST_LIMIT = 50;
const SORTS = ["default", "relevance", "created", "updated", "name"] as const;

export type MemoryListSort = (typeof SORTS)[number];
export type ListedMemoryMatchField = SearchMatchField;

export interface ListedMemoryMatch {
  readonly fields: ListedMemoryMatchField[];
  readonly snippet?: string;
  readonly semantic?: boolean;
}

export interface ListedMemory {
  readonly location: MemoryLocation;
  readonly name: string;
  readonly type: string;
  readonly description: string;
  readonly createdAt?: string;
  readonly modifiedAt?: string;
  readonly file: string;
  readonly match?: ListedMemoryMatch;
  readonly body?: string;
  readonly provenance?: ProvenanceLevel;
}

interface PreparedEntry {
  readonly entry: EntryRecord & { file: string };
  readonly description: string;
  readonly fields: SearchFields;
  readonly order: number;
  readonly provenance?: ProvenanceLevel;
}

export interface ListedMemoryInvalidFile {
  readonly file: string;
  readonly reason: string;
}

export interface MemoryListLibrary {
  readonly location: MemoryLocation;
  readonly path: string;
  readonly entries: ListedMemory[];
  readonly totalEntries: number;
  readonly matchedEntries: number;
  readonly indexUsage: number;
  readonly invalid: number;
  readonly invalidFiles: ListedMemoryInvalidFile[];
  readonly error?: string;
}

export interface ListMemoriesFilters {
  readonly scope?: "global" | "domain" | "profile";
  readonly domain?: string;
  readonly category?: MemoryCategory;
  readonly query?: string;
  readonly sort: MemoryListSort;
  readonly limit: number;
  readonly offset: number;
  readonly includeBody: boolean;
}

export interface ListMemoriesDetails {
  readonly ok: boolean;
  readonly libraries: MemoryListLibrary[];
  readonly message: string;
  readonly filters: ListMemoriesFilters;
  readonly warning?: string;
}

export interface ListMemoriesOptions {
  readonly domainStores: DomainStores;
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => DualMemConfig;
  readonly createSemanticProvider?: (config: SemanticProviderConfig) => SemanticSearchProvider;
  readonly usage?: UsageTracker;
  readonly provenance?: ProvenanceStore;
}

type ListMemoriesParams = {
  scope?: "global" | "domain" | "profile";
  domain?: string;
  category?: MemoryCategory;
  query?: string;
  sort?: MemoryListSort;
  limit?: number;
  offset?: number;
  includeBody?: boolean;
};

interface NormalizedParams {
  readonly scope?: "global" | "domain" | "profile";
  readonly domain?: string;
  readonly category?: MemoryCategory;
  readonly query?: string;
  readonly terms: string[];
  readonly sort: MemoryListSort;
  readonly limit: number;
  readonly offset: number;
  readonly includeBody: boolean;
}

type ParsedParams =
  | { readonly ok: true; readonly params: NormalizedParams; readonly filters: ListMemoriesFilters }
  | { readonly ok: false; readonly message: string; readonly filters: ListMemoriesFilters };

const DOMAIN_DESCRIPTION =
  'Which domain to list. Omit or pass "self" for the current project\'s own domain; pass a shared domain name for that domain. Used only when scope is "domain".';

const CategorySchema = Type.Union(
  MEMORY_CATEGORIES.map((category) => Type.Literal(category)),
  { description: "Only list entries of this category." },
);

const SortSchema = Type.Union(
  SORTS.map((sort) => Type.Literal(sort)),
  {
    description:
      'Order entries: "relevance" (default when query is set), "created" or "updated" (newest first), "name" (ascending), or "default" (injection order).',
  },
);

const Parameters = Type.Object({
  scope: Type.Optional(
    Type.Union([Type.Literal("global"), Type.Literal("domain"), Type.Literal("profile")], {
      description:
        'Omit to list the profile library, global library, and every active domain. "profile" lists only the person profile library; "global" lists only the global library; "domain" lists the domain named by the domain parameter.',
    }),
  ),
  domain: Type.Optional(Type.String({ description: DOMAIN_DESCRIPTION })),
  category: Type.Optional(CategorySchema),
  query: Type.Optional(
    Type.String({
      description:
        "Only list entries matching any query term (case-insensitive). Terms are Latin tokens of two or more characters and overlapping CJK bigrams, matched as substrings in name, description, or body. Ranked by relevance: each matched term adds ln(1 + N / df) * field weight, where N is the library entry count, df is entries containing the term, and field weight is name 3, description 2, body 1. Matched fields and a body snippet are included.",
    }),
  ),
  sort: Type.Optional(SortSchema),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: `Maximum entries per library after filtering and sorting (default ${DEFAULT_LIST_LIMIT}).`,
    }),
  ),
  offset: Type.Optional(
    Type.Integer({
      minimum: 0,
      description: "Number of matched entries to skip per library (default 0).",
    }),
  ),
  includeBody: Type.Optional(
    Type.Boolean({
      description: "Include each listed entry's full body (default false).",
    }),
  ),
});

export function createListMemoriesTool(options: ListMemoriesOptions): ToolDefinition {
  return {
    name: "dual_mem_list_memories",
    label: "List memories",
    description:
      "List memory entries in the profile library, the global library and every active domain with their category, name, description, created and updated timestamps, and source file, plus each library's index usage against its character limit. Filter by scope (profile/global/domain), category, or a relevance-ranked query (weighted term rarity across name, description, and body; see query); sort by relevance, dates, name, or injection order; paginate with limit/offset; include full bodies when needed. Use it when the user asks for a memory list or when entry dates matter; use dual_mem_read to read one entry's full body.",
    parameters: Parameters,
    renderShell: "self",
    renderCall(args, theme, context) {
      const params = args as ListMemoriesParams;
      const scope =
        params.scope === undefined
          ? "all"
          : params.scope === "profile"
            ? "profile"
            : params.scope === "global"
              ? "global"
              : params.domain?.trim() || "self";
      return new MemoryCard(
        {
          toolName: "dual_mem_list_memories",
          scope,
          category: params.category,
          summary: [params.query === undefined ? "List memories" : `Query: ${params.query}`],
          expanded: context.expanded,
        },
        theme as Theme,
      );
    },
    renderResult(result, renderOptions, theme) {
      const details = result.details as ListMemoriesDetails | undefined;
      if (details === undefined) {
        return new MemoryCard(
          {
            toolName: "dual_mem_list_memories",
            status: "error",
            statusText: "List failed",
            summary: ["No result details."],
          },
          theme,
        );
      }
      const failed = details.ok === false || result.isError === true;
      const filters = details.filters;
      const scope =
        filters.scope === undefined
          ? "all"
          : filters.scope === "profile"
            ? "profile"
            : filters.scope === "global"
              ? "global"
              : filters.domain?.trim() || "self";
      const config = options.ensureConfig?.();
      const dataDir = config?.dataDir ?? "";
      const indexLimit = config?.indexCharLimit ?? DEFAULT_INDEX_CHAR_LIMIT;
      const summary = renderListing(details, dataDir, indexLimit);
      if (failed && summary.length === 0) summary.push(details.message);
      const expandedDetails = renderExpandedDetails(details, dataDir);
      return new MemoryCard(
        {
          toolName: "dual_mem_list_memories",
          scope,
          category: filters.category,
          status: failed ? "error" : "success",
          statusText: failed ? "List failed" : "Listed",
          summary,
          expandedDetails,
          expanded: renderOptions.expanded,
        },
        theme,
      );
    },
    async execute(
      _toolCallId: string,
      rawParams: ListMemoriesParams,
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<{
      content: Array<{ type: "text"; text: string }>;
      details: ListMemoriesDetails;
      isError?: boolean;
    }> {
      const parsed = parseParams(rawParams ?? {});
      if (!parsed.ok) {
        return {
          content: [{ type: "text", text: parsed.message }],
          details: { ok: false, libraries: [], message: parsed.message, filters: parsed.filters },
          isError: true,
        };
      }
      const { params, filters } = parsed;
      const config = options.ensureConfig?.();
      const dataDir = config?.dataDir ?? "";
      const descriptionLimit = config?.descriptionCharLimit ?? DEFAULT_DESCRIPTION_CHAR_LIMIT;
      const selected = await selectLibraries(options.domainStores, ctx, params);
      if ("error" in selected) {
        return {
          content: [{ type: "text", text: selected.error }],
          details: { ok: false, libraries: [], message: selected.error, filters },
          isError: true,
        };
      }
      const loaded: Array<{
        location: MemoryLocation;
        store: EntryStore;
        state: Awaited<ReturnType<EntryStore["read"]>>;
        prepared: PreparedEntry[];
      }> = [];
      const provenance = options.provenance;
      const provenanceState = provenance === undefined ? undefined : await provenance.read();
      const readFailures: Array<{ location: MemoryLocation; store: EntryStore; error: string }> =
        [];
      for (const { location, store } of selected) {
        try {
          const state = await store.read();
          const prepared: PreparedEntry[] = [];
          let order = 0;
          for (const entry of state.entries) {
            order += 1;
            if (params.category !== undefined && entry.type !== params.category) continue;
            const description =
              entry.description ?? defaultDescription(entry.body, descriptionLimit);
            const withFile = entry as EntryRecord & { file: string };
            const provenanceLevel = effectiveProvenance(
              provenanceState,
              provenance === undefined ? undefined : (dir, name) => provenance.keyFor(dir, name),
              store.dir,
              entry.name,
            );
            prepared.push({
              entry: withFile,
              description,
              fields: prepareSearchFields(entry.name, description, entry.body),
              order,
              ...(provenanceLevel === undefined ? {} : { provenance: provenanceLevel }),
            });
          }
          loaded.push({ location, store, state, prepared });
        } catch (error) {
          readFailures.push({
            location,
            store,
            error: `Cannot read ${store.dir}: ${String(error)}`,
          });
        }
      }

      const semanticScores = new Map<PreparedEntry, number>();
      let semanticWarning: string | undefined;
      const semanticProviderConfig = config?.semantic?.provider ?? null;
      if (
        params.query !== undefined &&
        semanticProviderConfig !== null &&
        params.terms.length > 0
      ) {
        const allPrepared = loaded.flatMap((item) => item.prepared);
        if (allPrepared.length > 0) {
          let localIndex: ReturnType<typeof openLocalIndex>;
          try {
            localIndex = dataDir === "" ? undefined : openLocalIndex(dataDir);
          } catch {
            localIndex = undefined;
          }
          const providerSig = semanticProviderSignature(semanticProviderConfig);
          const entryTexts = allPrepared.map((item) => entrySemanticText(item.entry));
          const entryHashes = entryTexts.map(semanticTextHash);
          const vectors = new Map<string, readonly number[]>(
            localIndex?.readEmbeddings(providerSig, entryHashes) ?? [],
          );
          const missingIndexes = allPrepared
            .map((_item, index) => index)
            .filter((index) => !vectors.has(entryHashes[index] ?? ""));
          try {
            const createProvider = options.createSemanticProvider ?? createCommandSemanticProvider;
            const provider = createProvider(semanticProviderConfig);
            const texts = [params.query, ...missingIndexes.map((index) => entryTexts[index] ?? "")];
            const embedded = validateSemanticVectors(await provider.embed(texts), texts.length);
            const queryVector = embedded[0];
            if (queryVector === undefined) {
              throw new Error("semantic provider returned no query vector");
            }
            const fresh: Array<{ contentHash: string; vector: readonly number[] }> = [];
            for (const [position, entryIndex] of missingIndexes.entries()) {
              const vector = embedded[position + 1];
              if (vector === undefined) continue;
              const contentHash = entryHashes[entryIndex];
              if (contentHash === undefined) continue;
              vectors.set(contentHash, vector);
              fresh.push({ contentHash, vector });
            }
            if (fresh.length > 0 && localIndex !== undefined) {
              try {
                localIndex.writeEmbeddings(providerSig, fresh);
              } catch {
                // Cache write failure does not break search.
              }
            }
            for (const [index, prepared] of allPrepared.entries()) {
              const entryVector = vectors.get(entryHashes[index] ?? "");
              if (entryVector === undefined) continue;
              const similarity = cosineSimilarity(queryVector, entryVector);
              if (similarity >= SEMANTIC_MIN_SIMILARITY) {
                semanticScores.set(prepared, similarity);
              }
            }
          } catch (error) {
            semanticWarning = `Semantic search unavailable: ${error instanceof Error ? error.message : String(error)}; falling back to lexical search.`;
          } finally {
            try {
              localIndex?.close();
            } catch {
              // Ignore.
            }
          }
        }
      }

      const libraries: MemoryListLibrary[] = [];
      for (const { location, store } of selected) {
        const failure = readFailures.find(
          (item) => item.location === location && item.store === store,
        );
        if (failure !== undefined) {
          libraries.push({
            location,
            path: store.dir,
            entries: [],
            totalEntries: 0,
            matchedEntries: 0,
            indexUsage: 0,
            invalid: 0,
            invalidFiles: [],
            error: failure.error,
          });
          continue;
        }
        const library = loaded.find((item) => item.location === location && item.store === store);
        if (library === undefined) continue;
        const { state, prepared } = library;
        const idf = buildIdf(prepared, params.terms);
        const matched: Array<{
          entry: ListedMemory;
          score: number;
          order: number;
          lexical: boolean;
        }> = [];
        for (const item of prepared) {
          const lexical = matchQuery(item, params.terms, idf);
          const similarity = semanticScores.get(item);
          const semantic = similarity !== undefined;
          if (lexical === undefined && !semantic) continue;
          const match: ListedMemoryMatch | undefined =
            lexical !== undefined
              ? { ...lexical.match, ...(semantic ? { semantic: true } : {}) }
              : semantic
                ? { fields: [], semantic: true }
                : undefined;
          const listed: ListedMemory = {
            location,
            name: item.entry.name,
            type: item.entry.type,
            description: item.description,
            ...(item.entry.createdAt === undefined ? {} : { createdAt: item.entry.createdAt }),
            ...(item.entry.modifiedAt === undefined ? {} : { modifiedAt: item.entry.modifiedAt }),
            file: item.entry.file,
            ...(match === undefined || (match.fields.length === 0 && match.semantic !== true)
              ? {}
              : { match }),
            ...(params.includeBody ? { body: item.entry.body } : {}),
            ...(item.provenance === undefined ? {} : { provenance: item.provenance }),
          };
          const score =
            lexical !== undefined ? lexical.score + (similarity ?? 0) * 0.1 : (similarity ?? 0);
          matched.push({ entry: listed, score, order: item.order, lexical: lexical !== undefined });
        }
        const sorted = sortMatched(matched, params.sort);
        const page = sorted
          .slice(params.offset, params.offset + params.limit)
          .map((item) => item.entry);
        libraries.push({
          location,
          path: state.path,
          entries: page,
          totalEntries: state.entries.length,
          matchedEntries: sorted.length,
          indexUsage: state.indexUsage,
          invalid: state.invalid.length,
          invalidFiles: state.invalid.map((item) => ({ file: item.file, reason: item.reason })),
        });
        if (page.length > 0) {
          await options.usage?.recordLists(
            store.dir,
            page.map((entry) => entry.name),
          );
        }
      }
      const message = renderListing(
        {
          ok: true,
          libraries,
          message: "",
          filters,
          ...(semanticWarning === undefined ? {} : { warning: semanticWarning }),
        },
        dataDir,
        config?.indexCharLimit ?? DEFAULT_INDEX_CHAR_LIMIT,
      ).join("\n");
      const hasUsableLibrary = libraries.some((library) => library.error === undefined);
      return {
        content: [{ type: "text", text: message }],
        details: {
          ok: hasUsableLibrary,
          libraries,
          message,
          filters,
          ...(semanticWarning === undefined ? {} : { warning: semanticWarning }),
        },
        ...(hasUsableLibrary ? {} : { isError: true }),
      };
    },
  };
}

function parseParams(raw: ListMemoriesParams): ParsedParams {
  const defaultFilters: ListMemoriesFilters = {
    sort: "default",
    limit: DEFAULT_LIST_LIMIT,
    offset: 0,
    includeBody: false,
  };
  const fail = (message: string): ParsedParams => ({ ok: false, message, filters: defaultFilters });
  const scope = raw.scope;
  if (scope !== undefined && scope !== "global" && scope !== "domain" && scope !== "profile") {
    return fail(
      `Invalid scope "${String(scope)}". Use "global", "domain" or "profile", or omit scope to list every library.`,
    );
  }
  if (raw.domain !== undefined && typeof raw.domain !== "string") {
    return fail("domain must be a string.");
  }
  if (raw.domain !== undefined && scope !== "domain") {
    return fail('Pass scope: "domain" to use the domain parameter, or omit domain.');
  }
  if (raw.domain !== undefined && raw.domain.trim() === "") {
    return fail('Domain name is empty. Pass "self" or a shared domain name.');
  }
  if (raw.category !== undefined && !MEMORY_CATEGORIES.includes(raw.category)) {
    return fail(
      `Invalid category "${String(raw.category)}". Use one of: ${MEMORY_CATEGORIES.join(", ")}.`,
    );
  }
  if (raw.query !== undefined && typeof raw.query !== "string") {
    return fail("query must be a string.");
  }
  const query = raw.query?.trim();
  if (raw.query !== undefined && query === "") {
    return fail("Query cannot be empty; omit query to list every entry.");
  }
  if (raw.sort !== undefined && !SORTS.includes(raw.sort)) {
    return fail(`Invalid sort "${String(raw.sort)}". Use one of: ${SORTS.join(", ")}.`);
  }
  if (
    raw.limit !== undefined &&
    (typeof raw.limit !== "number" || !Number.isInteger(raw.limit) || raw.limit < 1)
  ) {
    return fail("limit must be a positive integer.");
  }
  if (
    raw.offset !== undefined &&
    (typeof raw.offset !== "number" || !Number.isInteger(raw.offset) || raw.offset < 0)
  ) {
    return fail("offset must be a non-negative integer.");
  }
  if (raw.includeBody !== undefined && typeof raw.includeBody !== "boolean") {
    return fail("includeBody must be true or false.");
  }
  const domain = scope === "domain" ? raw.domain?.trim() || "self" : undefined;
  const terms = query === undefined ? [] : searchTerms(query);
  const sort = raw.sort ?? (terms.length > 0 ? "relevance" : "default");
  const limit = raw.limit ?? DEFAULT_LIST_LIMIT;
  const offset = raw.offset ?? 0;
  const includeBody = raw.includeBody ?? false;
  const filters: ListMemoriesFilters = {
    ...(scope === undefined ? {} : { scope }),
    ...(domain === undefined ? {} : { domain }),
    ...(raw.category === undefined ? {} : { category: raw.category }),
    ...(query === undefined ? {} : { query }),
    sort,
    limit,
    offset,
    includeBody,
  };
  const params: NormalizedParams = {
    ...(scope === undefined ? {} : { scope }),
    ...(domain === undefined ? {} : { domain }),
    ...(raw.category === undefined ? {} : { category: raw.category }),
    ...(query === undefined ? {} : { query }),
    terms,
    sort,
    limit,
    offset,
    includeBody,
  };
  return { ok: true, params, filters };
}

async function selectLibraries(
  domainStores: DomainStores,
  ctx: ExtensionContext,
  params: NormalizedParams,
): Promise<Array<{ location: MemoryLocation; store: EntryStore }> | { error: string }> {
  if (params.scope === undefined) return domainStores.resolveAll(ctx);
  const location: MemoryLocation =
    params.scope === "profile"
      ? "profile"
      : params.scope === "global"
        ? "global"
        : (params.domain ?? "self");
  const resolved = await domainStores.resolve(ctx, location);
  if (!resolved.ok) return { error: resolved.message };
  return [{ location, store: resolved.value.store }];
}

function buildIdf(
  prepared: readonly PreparedEntry[],
  terms: readonly string[],
): Map<string, number> {
  return buildSearchIdf(prepared, terms);
}

function matchQuery(
  item: PreparedEntry,
  terms: readonly string[],
  idf: ReadonlyMap<string, number>,
): { fields: ListedMemoryMatchField[]; match: ListedMemoryMatch; score: number } | undefined {
  const result = matchSearchFields(item.fields, item.entry.body, terms, idf);
  if (result === undefined) return undefined;
  return {
    fields: result.fields,
    match: {
      fields: result.fields,
      ...(result.snippet === undefined ? {} : { snippet: result.snippet }),
    },
    score: result.score,
  };
}

function sortMatched<
  T extends { entry: ListedMemory; score: number; order: number; lexical?: boolean },
>(items: readonly T[], sort: MemoryListSort): T[] {
  const sorted = [...items];
  if (sort === "default") return sorted.sort((left, right) => left.order - right.order);
  if (sort === "relevance") {
    return sorted.sort((left, right) => {
      if (left.lexical !== right.lexical) return left.lexical ? -1 : 1;
      if (right.score !== left.score) return right.score - left.score;
      return left.order - right.order;
    });
  }
  if (sort === "created" || sort === "updated") {
    return sorted.sort((left, right) => {
      const leftTime = sortTime(left.entry, sort);
      const rightTime = sortTime(right.entry, sort);
      if (rightTime !== leftTime) return rightTime - leftTime;
      return left.order - right.order;
    });
  }
  return sorted.sort((left, right) => {
    const leftName = left.entry.name.toLowerCase();
    const rightName = right.entry.name.toLowerCase();
    if (leftName !== rightName) return leftName < rightName ? -1 : 1;
    const original =
      left.entry.name < right.entry.name ? -1 : left.entry.name > right.entry.name ? 1 : 0;
    if (original !== 0) return original;
    return left.order - right.order;
  });
}

function sortTime(entry: ListedMemory, sort: "created" | "updated"): number {
  const raw = sort === "created" ? entry.createdAt : (entry.modifiedAt ?? entry.createdAt);
  if (raw === undefined) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function filtersEntries(filters: ListMemoriesFilters): boolean {
  return filters.category !== undefined || (filters.query ?? "") !== "";
}

function entryDisplayPath(file: string, dataDir: string): string {
  if (dataDir === "") return displayMemoryPath(file);
  const rel = relative(dataDir, file).replaceAll("\\", "/");
  if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) return rel;
  return displayMemoryPath(file);
}

function libraryCount(library: MemoryListLibrary, filtered: boolean, offset: number): string {
  const total = library.totalEntries;
  const matched = library.matchedEntries;
  const shown = library.entries.length;
  const word = total === 1 ? "entry" : "entries";
  if (total === 0) return "0 entries";
  if (filtered) {
    if (shown === matched && offset === 0) return `${matched} of ${total} ${word}`;
    if (shown === 0) return `0 of ${matched} matched (${total} total)`;
    return `showing ${offset + 1}-${offset + shown} of ${matched} matched (${total} total)`;
  }
  if (shown === total && offset === 0) return `${total} ${word}`;
  if (shown === 0) return `showing 0 of ${total} ${word}`;
  return `showing ${offset + 1}-${offset + shown} of ${total} ${word}`;
}

function renderEntryLine(entry: ListedMemory, dataDir: string, includeBody: boolean): string[] {
  const created = formatDate(entry.createdAt) ?? entry.createdAt ?? "unknown";
  const updatedRaw = entry.modifiedAt;
  const provenanceTag =
    entry.provenance === undefined ? "" : ` ${provenanceLabel(entry.provenance)}`;
  const parts = [
    `- [${entry.type}] ${entry.name}${provenanceTag} — ${entry.description}`,
    `created ${created}`,
  ];
  if (updatedRaw !== undefined) {
    const updated = formatDate(updatedRaw) ?? updatedRaw;
    if (updated !== created) parts.push(`updated ${updated}`);
  }
  parts.push(`file ${entryDisplayPath(entry.file, dataDir)}`);
  if (
    entry.match !== undefined &&
    (entry.match.fields.length > 0 || entry.match.semantic === true)
  ) {
    const matchParts: string[] = [...entry.match.fields];
    if (entry.match.semantic === true) matchParts.push("semantic");
    parts.push(`match ${matchParts.join(",")}`);
    if (!includeBody && entry.match.snippet !== undefined) parts.push(`“${entry.match.snippet}”`);
  }
  const lines = [parts.join(" · ")];
  if (includeBody && entry.body !== undefined) {
    if (entry.body === "") lines.push("  body: (empty)");
    else {
      lines.push("  body:");
      for (const bodyLine of entry.body.split("\n")) lines.push(`    ${bodyLine}`);
    }
  }
  return lines;
}

function renderLibraryLines(
  library: MemoryListLibrary,
  prefix: "## profile" | "## global" | "## domains/self" | "shared",
  filtered: boolean,
  offset: number,
  dataDir: string,
  includeBody: boolean,
  indexLimit: number,
  sharedName?: string,
): string[] {
  const prefixHeading = prefix === "shared" ? `### ${sharedName ?? ""}` : prefix;
  if (library.error !== undefined) return [`${prefixHeading} — unavailable (${library.error})`];
  const lines = [
    `${prefixHeading} — ${libraryCount(library, filtered, offset)}${library.invalid > 0 ? `, ${library.invalid} invalid files` : ""} · index ${formatIndexCapacity(library.indexUsage, indexLimit)}`,
  ];
  if (library.entries.length === 0) {
    if (library.totalEntries === 0) lines.push("(empty)");
    else if (library.matchedEntries === 0) lines.push("(no matches)");
    else lines.push("(no entries at this offset)");
  } else {
    for (const entry of library.entries)
      lines.push(...renderEntryLine(entry, dataDir, includeBody));
    const shown = offset + library.entries.length;
    if (shown < library.matchedEntries) {
      const remaining = library.matchedEntries - shown;
      lines.push(`… ${remaining} more ${remaining === 1 ? "entry" : "entries"} (offset ${shown})`);
    }
  }
  for (const invalid of library.invalidFiles) {
    lines.push(`! invalid ${entryDisplayPath(invalid.file, dataDir)}: ${invalid.reason}`);
  }
  return lines;
}

function renderListing(
  details: ListMemoriesDetails,
  dataDir: string,
  indexLimit: number,
): string[] {
  if (details.libraries.length === 0) return details.message === "" ? [] : [details.message];
  const filters = details.filters;
  const filtered = filtersEntries(filters);
  const attrs = [`dir="${escapeAttribute(displayMemoryPath(dataDir))}"`];
  if (filters.category !== undefined) attrs.push(`category="${escapeAttribute(filters.category)}"`);
  if (filters.query !== undefined) attrs.push(`query="${escapeAttribute(filters.query)}"`);
  const lines = [`<dual-mem-memory ${attrs.join(" ")}>`];
  if (details.warning !== undefined) lines.push(`! ${details.warning}`);
  const profileLibrary = details.libraries.find((library) => library.location === "profile");
  const globalLibrary = details.libraries.find((library) => library.location === "global");
  const sharedLibraries = details.libraries.filter(
    (library) =>
      library.location !== "profile" &&
      library.location !== "global" &&
      library.location !== "self",
  );
  const selfLibrary = details.libraries.find((library) => library.location === "self");
  if (profileLibrary !== undefined) {
    lines.push(
      ...renderLibraryLines(
        profileLibrary,
        "## profile",
        filtered,
        filters.offset,
        dataDir,
        filters.includeBody,
        indexLimit,
      ),
    );
  }
  if (globalLibrary !== undefined) {
    lines.push(
      ...renderLibraryLines(
        globalLibrary,
        "## global",
        filtered,
        filters.offset,
        dataDir,
        filters.includeBody,
        indexLimit,
      ),
    );
  }
  if (sharedLibraries.length > 0) {
    lines.push("## domains/shared");
    for (const library of sharedLibraries) {
      lines.push(
        ...renderLibraryLines(
          library,
          "shared",
          filtered,
          filters.offset,
          dataDir,
          filters.includeBody,
          indexLimit,
          library.location,
        ),
      );
    }
  }
  if (selfLibrary !== undefined) {
    lines.push(
      ...renderLibraryLines(
        selfLibrary,
        "## domains/self",
        filtered,
        filters.offset,
        dataDir,
        filters.includeBody,
        indexLimit,
      ),
    );
  }
  lines.push("</dual-mem-memory>");
  return lines;
}

function renderExpandedDetails(details: ListMemoriesDetails, dataDir: string): string[] {
  const lines: string[] = [];
  for (const library of details.libraries) {
    if (library.error !== undefined) continue;
    lines.push(`${library.location}: ${library.path}`);
    for (const invalid of library.invalidFiles) {
      lines.push(`invalid: ${entryDisplayPath(invalid.file, dataDir)} (${invalid.reason})`);
    }
  }
  return lines;
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
