/**
 * `dual_mem_read`: read memory. With no scope it returns the global library
 * plus every active domain (same text as the injection, plus paths and usage);
 * with a name it finds one entry across the libraries and returns its full
 * body. Exact name matches win; a unique substring match is the fallback.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type {
  ExtensionContext,
  ExtensionToolContext,
  Theme,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { formatIndexCapacity } from "../capacity.js";
import {
  DEFAULT_DESCRIPTION_CHAR_LIMIT,
  DEFAULT_INDEX_CHAR_LIMIT,
  type DualMemConfig,
} from "../config.js";
import type { DomainStores, MemoryLocation } from "../domain-stores.js";
import type { EntryRecord } from "../entry-file.js";
import { indexLine } from "../entry-file.js";
import type { EntryStore } from "../entry-store.js";
import {
  effectiveProvenance,
  type ProvenanceLevel,
  type ProvenanceStore,
  provenanceLabel,
} from "../provenance.js";
import { entryMatchesSubstring } from "../search.js";
import { MemoryCard } from "../ui/memory-card.js";
import type { UsageTracker } from "../usage.js";

export interface ReadLibrarySummary {
  readonly location: MemoryLocation;
  readonly path: string;
  readonly description?: string;
  readonly entries: EntryRecord[];
  readonly invalid: number;
  readonly indexUsage: number;
  readonly indexLimit: number;
  readonly provenance?: Record<string, ProvenanceLevel>;
  readonly error?: string;
}

export interface ReadToolDetails {
  readonly ok: boolean;
  readonly libraries: ReadLibrarySummary[];
  readonly message: string;
  readonly found?: {
    location: MemoryLocation;
    entry: EntryRecord;
    provenance?: ProvenanceLevel;
  };
}

export interface ReadToolOptions {
  readonly domainStores: DomainStores;
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => DualMemConfig;
  readonly usage?: UsageTracker;
  readonly provenance?: ProvenanceStore;
}

type ReadParams = {
  scope?: "global" | "domain" | "profile";
  domain?: string;
  name?: string;
};

const DOMAIN_DESCRIPTION =
  'Which domain to read. Omit or pass "self" for the current project\'s own domain; pass a shared domain name for that domain. Omit scope entirely to read global plus every active domain.';

const ReadParameters = Type.Object({
  scope: Type.Optional(
    Type.Union([Type.Literal("global"), Type.Literal("domain"), Type.Literal("profile")], {
      description:
        'Omit to read the profile library, global library, and every active domain at once (the recommended first call). "profile" reads only the person profile library; "global" reads only the global library; "domain" reads the domain named by the domain parameter.',
    }),
  ),
  domain: Type.Optional(Type.String({ description: DOMAIN_DESCRIPTION })),
  name: Type.Optional(
    Type.String({
      description:
        "An entry name or distinctive substring. When given, the tool searches the selected libraries and returns the full body of the single match.",
    }),
  ),
});

export function createReadTool(options: ReadToolOptions): ToolDefinition {
  return {
    name: "dual_mem_read",
    label: "Read memory",
    description:
      "Read long-term memory entries. With no arguments this returns the injected index (profile, global, plus every active domain) with paths and each library's index usage against its character limit, including near-full and full warnings. Pass a name to fetch one entry's full body; use it before saving or updating a related fact to avoid duplicates.",
    parameters: ReadParameters,
    renderShell: "self",
    renderCall(args, theme, context) {
      const params = args as ReadParams;
      const scope =
        params.scope === undefined && params.name === undefined
          ? "all"
          : params.scope === "profile"
            ? "profile"
            : params.scope === "global"
              ? "global"
              : params.domain?.trim() || "self";
      return new MemoryCard(
        {
          toolName: "dual_mem_read",
          scope,
          summary: [params.name !== undefined ? `“${params.name}”` : "Read memory index"],
          expandedDetails: params.name !== undefined ? [`Name: ${params.name}`] : [],
          expanded: context.expanded,
        },
        theme as Theme,
      );
    },
    renderResult(result, renderOptions, theme) {
      const descriptionLimit =
        options.ensureConfig?.()?.descriptionCharLimit ?? DEFAULT_DESCRIPTION_CHAR_LIMIT;
      const details = result.details as ReadToolDetails | undefined;
      if (details === undefined) {
        return new MemoryCard(
          {
            toolName: "dual_mem_read",
            status: "error",
            statusText: "Read failed",
            summary: ["No result details."],
            expanded: renderOptions.expanded,
          },
          theme,
        );
      }
      const failed = details.ok === false || result.isError === true;
      if (details.found !== undefined) {
        const entry = details.found.entry;
        return new MemoryCard(
          {
            toolName: "dual_mem_read",
            scope: details.found.location,
            category: entry.type,
            status: failed ? "error" : "success",
            statusText: failed ? "Read failed" : "Found",
            summary: [entry.name],
            expandedDetails: [
              `Library: ${details.found.location}`,
              entry.description !== undefined ? `Description: ${entry.description}` : "",
              `Body: ${entry.body}`,
            ].filter((line) => line !== ""),
            expanded: renderOptions.expanded,
          },
          theme,
        );
      }
      const summary = details.libraries.map((library) => {
        if (library.error !== undefined)
          return `${library.location} · unavailable: ${library.error}`;
        return `${library.location} · ${library.entries.length} entries · ${formatIndexCapacity(library.indexUsage, library.indexLimit)}`;
      });
      const expandedDetails = details.libraries.flatMap((library) => {
        if (library.error !== undefined)
          return [`${library.location}: unavailable (${library.error})`];
        const lines =
          library.entries.length === 0
            ? ["(empty)"]
            : library.entries.map((entry) => indexLine(entry, descriptionLimit));
        return [`${library.location} (${library.path})`, ...lines];
      });
      return new MemoryCard(
        {
          toolName: "dual_mem_read",
          scope: "all",
          status: failed ? "error" : "success",
          statusText: failed ? "Read failed" : "Read",
          summary,
          expandedDetails,
          expanded: renderOptions.expanded,
        },
        theme,
      );
    },
    async execute(
      _toolCallId: string,
      params: ReadParams,
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionToolContext,
    ): Promise<{
      content: Array<{ type: "text"; text: string }>;
      details: ReadToolDetails;
      isError?: boolean;
    }> {
      const config = options.ensureConfig?.();
      const provenance = options.provenance;
      const provenanceState = provenance === undefined ? undefined : await provenance.read();
      const libraries = await selectLibraries(options.domainStores, ctx, params);
      if ("error" in libraries) {
        return {
          content: [{ type: "text", text: libraries.error }],
          details: { ok: false, libraries: [], message: libraries.error },
          isError: true,
        };
      }

      if (params.name !== undefined) {
        return readByName(
          libraries,
          params.name,
          config?.descriptionCharLimit ?? DEFAULT_DESCRIPTION_CHAR_LIMIT,
          options.usage,
          provenance,
          provenanceState,
        );
      }

      const summaries: ReadLibrarySummary[] = [];
      for (const { location, store } of libraries) {
        const description =
          location === "global" || location === "self" || location === "profile"
            ? undefined
            : config?.domainDefinitions[location]?.description;
        const summary = await readLibrary(
          location,
          store,
          description,
          config?.indexCharLimit ?? DEFAULT_INDEX_CHAR_LIMIT,
          provenance,
          provenanceState,
        );
        summaries.push(summary);
        if (summary.error === undefined && summary.entries.length > 0) {
          await options.usage?.recordLists(
            store.dir,
            summary.entries.map((entry) => entry.name),
          );
        }
      }
      const descriptionLimit = config?.descriptionCharLimit ?? DEFAULT_DESCRIPTION_CHAR_LIMIT;
      const sections = summaries.map((library) => renderLibrary(library, descriptionLimit));
      const message = sections.join("\n\n");
      const hasUsableLibrary = summaries.some((library) => library.error === undefined);
      return {
        content: [{ type: "text", text: message }],
        details: { ok: hasUsableLibrary, libraries: summaries, message },
        ...(hasUsableLibrary ? {} : { isError: true }),
      };
    },
  };
}

async function selectLibraries(
  domainStores: DomainStores,
  ctx: ExtensionContext,
  params: ReadParams,
): Promise<Array<{ location: MemoryLocation; store: EntryStore }> | { error: string }> {
  if (params.scope === undefined) {
    return domainStores.resolveAll(ctx);
  }
  const location: MemoryLocation =
    params.scope === "profile"
      ? "profile"
      : params.scope === "global"
        ? "global"
        : params.domain?.trim() || "self";
  const resolved = await domainStores.resolve(ctx, location);
  if (!resolved.ok) return { error: resolved.message };
  return [{ location, store: resolved.value.store }];
}

async function readByName(
  libraries: Array<{ location: MemoryLocation; store: EntryStore }>,
  needle: string,
  descriptionLimit: number,
  usage: UsageTracker | undefined,
  provenance: ProvenanceStore | undefined,
  provenanceState: Awaited<ReturnType<ProvenanceStore["read"]>> | undefined,
): Promise<{
  content: Array<{ type: "text"; text: string }>;
  details: ReadToolDetails;
  isError?: boolean;
}> {
  const levelFor = (dir: string, entry: EntryRecord): ProvenanceLevel | undefined =>
    effectiveProvenance(
      provenanceState,
      provenance === undefined
        ? undefined
        : (entriesDir, name) => provenance.keyFor(entriesDir, name),
      dir,
      entry.name,
    );
  const query = needle.trim();
  if (query === "") {
    const message = "Pass the entry name, or a substring to match it by.";
    return {
      content: [{ type: "text", text: message }],
      details: { ok: false, libraries: [], message },
      isError: true,
    };
  }
  const exact: {
    location: MemoryLocation;
    entry: EntryRecord & { file: string };
    dir: string;
  }[] = [];
  const partial: {
    location: MemoryLocation;
    entry: EntryRecord & { file: string };
    dir: string;
  }[] = [];
  const errors: string[] = [];
  for (const { location, store } of libraries) {
    try {
      const state = await store.read();
      for (const entry of state.entries) {
        const withFile = entry as EntryRecord & { file: string };
        if (entry.name === query) exact.push({ location, entry: withFile, dir: store.dir });
        else if (entryMatchesSubstring(entry, query))
          partial.push({ location, entry: withFile, dir: store.dir });
      }
    } catch (error) {
      errors.push(`${location}: ${String(error)}`);
    }
  }
  const matches = exact.length > 0 ? exact : partial;
  if (matches.length === 0) {
    const message =
      errors.length > 0
        ? `No entry matches "${query}". Library errors: ${errors.join("; ")}`
        : `No entry matches "${query}".`;
    return {
      content: [{ type: "text", text: message }],
      details: { ok: false, libraries: [], message },
      isError: true,
    };
  }
  if (matches.length > 1) {
    const list = matches.map((match, index) => {
      const level = levelFor(match.dir, match.entry);
      const tag = level === undefined ? "" : ` ${provenanceLabel(level)}`;
      return `${index + 1}. [${match.location}] ${indexLine(match.entry, descriptionLimit)}${tag}`;
    });
    const message = `"${query}" matches ${matches.length} entries. Use the exact entry name.\n${list.join("\n")}`;
    return {
      content: [{ type: "text", text: message }],
      details: { ok: false, libraries: [], message },
      isError: true,
    };
  }
  const match = matches[0];
  if (match === undefined) {
    const message = "No entry matches the query.";
    return {
      content: [{ type: "text", text: message }],
      details: { ok: false, libraries: [], message },
      isError: true,
    };
  }
  await usage?.recordRead(match.dir, match.entry.name);
  const provenanceLevel = levelFor(match.dir, match.entry);
  const provenanceTag = provenanceLevel === undefined ? "" : ` ${provenanceLabel(provenanceLevel)}`;
  const body = [
    `Found in ${match.location} (${match.entry.file}).`,
    `${indexLine(match.entry, descriptionLimit)}${provenanceTag}`,
    "",
    match.entry.body,
  ].join("\n");
  return {
    content: [{ type: "text", text: body }],
    details: {
      ok: true,
      libraries: [],
      message: body,
      found: {
        location: match.location,
        entry: match.entry,
        ...(provenanceLevel === undefined ? {} : { provenance: provenanceLevel }),
      },
    },
  };
}

async function readLibrary(
  location: MemoryLocation,
  store: EntryStore,
  description: string | undefined,
  indexLimit: number,
  provenance: ProvenanceStore | undefined,
  provenanceState: Awaited<ReturnType<ProvenanceStore["read"]>> | undefined,
): Promise<ReadLibrarySummary> {
  try {
    const state = await store.read();
    const levels: Record<string, ProvenanceLevel> = {};
    if (provenance !== undefined) {
      for (const entry of state.entries) {
        const level = effectiveProvenance(
          provenanceState,
          (dir, name) => provenance.keyFor(dir, name),
          store.dir,
          entry.name,
        );
        if (level !== undefined) levels[entry.name] = level;
      }
    }
    return {
      location,
      path: state.path,
      ...(description === undefined ? {} : { description }),
      entries: state.entries,
      invalid: state.invalid.length,
      indexUsage: state.indexUsage,
      indexLimit,
      ...(provenance === undefined ? {} : { provenance: levels }),
    };
  } catch (error) {
    return {
      location,
      path: store.dir,
      entries: [],
      invalid: 0,
      indexUsage: 0,
      indexLimit,
      error: `Cannot read ${store.dir}: ${String(error)}`,
    };
  }
}

function renderLibrary(library: ReadLibrarySummary, descriptionLimit: number): string {
  const label =
    library.location === "profile"
      ? "Profile memory"
      : library.location === "global"
        ? "Global memory"
        : library.location === "self"
          ? "This project (self domain)"
          : `Domain ${library.location}`;
  if (library.error !== undefined) return `${label}: unavailable (${library.error})`;
  const title = library.description === undefined ? label : `${label} — ${library.description}`;
  const header = `${title} (${library.path}) — ${library.entries.length} entries, index ${formatIndexCapacity(library.indexUsage, library.indexLimit)}`;
  const body =
    library.entries.length === 0
      ? "(empty)"
      : library.entries
          .map((entry) => {
            const level = library.provenance?.[entry.name];
            const tag = level === undefined ? "" : ` ${provenanceLabel(level)}`;
            return `${indexLine(entry, descriptionLimit)}${tag}`;
          })
          .join("\n");
  const invalid =
    library.invalid > 0 ? `\nInvalid entry files: ${library.invalid} (run /dual-mem status)` : "";
  return `${header}\n${body}${invalid}`;
}
