/**
 * Read-only investigation tools: search and read memories, captures, candidates,
 * duplicates, stats, domains, project context, documentation and doc reads.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { lstat, realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { ToolExecutionResult } from "@earendil-works/pi-durable";
import { type BundleOperation, bundleSignature } from "../bundle-store.js";
import type { CaptureRecord } from "../capture-store.js";
import { DEFAULT_CAPTURE_WINDOW } from "../config.js";
import {
  collectCachedDocumentationSources,
  DOC_MAX_FILE_BYTES,
  type DocumentationSource,
  insideRoot,
  loadDocumentationFile,
} from "../documentation-duplicates.js";
import {
  clusterDuplicates,
  DREAM_DUPLICATE_MAX_CLUSTERS,
  DREAM_DUPLICATE_THRESHOLD,
} from "../dream-duplicates.js";
import {
  DREAM_STALE_DAYS,
  type DreamDomainSnapshot,
  type DreamEntrySnapshot,
  type DreamLibrarySnapshot,
  describeScanWindow,
  renderDreamFindings,
} from "../dream-prompt.js";
import type { DreamRunInput } from "../dream-validation.js";
import type { ProvisionalCandidate } from "../provisional-store.js";
import { REJECTION_CODE_DESCRIPTIONS } from "../review-store.js";
import { buildDreamGuide, DREAM_GUIDE_TOPICS, isDreamGuideTopic } from "./guides.js";
import type { DreamToolRunState } from "./tool-state.js";
import { DreamToolboxGroup, textResult } from "./tool-support.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const DOC_DEFAULT_LIMIT = 10;
const DOC_MAX_LIMIT = 20;
const DOC_READ_DEFAULT_LINES = 200;
const DOC_READ_MAX_LINES = 400;
const DOC_READ_MAX_CHARS = 40_000;

const DEFAULT_DUPLICATE_THRESHOLD = DREAM_DUPLICATE_THRESHOLD;
const MAX_DUPLICATE_CLUSTERS = DREAM_DUPLICATE_MAX_CLUSTERS;
const STALE_MS = DREAM_STALE_DAYS * 24 * 60 * 60 * 1_000;

export function clampLimit(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

export function clampOffset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function requestedQueries(query: unknown, queries: unknown): string[] {
  const batch = Array.isArray(queries)
    ? queries.filter((item): item is string => typeof item === "string").map((item) => item.trim())
    : [];
  const requested = batch.some((item) => item !== "")
    ? batch
    : typeof query === "string"
      ? [query.trim()]
      : [];
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const item of requested) {
    if (item === "") continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

export function parseDateArg(
  value: unknown,
  label: string,
): number | undefined | { error: string } {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") return { error: `${label} must be an ISO date string` };
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return { error: `${label} is not a valid date: ${value}` };
  return parsed;
}

export function parseThreshold(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_DUPLICATE_THRESHOLD;
  return Math.min(1, Math.max(0.1, value));
}

export function selectedLibraries(
  input: DreamRunInput,
  scope: unknown,
  domain: unknown,
): readonly DreamLibrarySnapshot[] {
  const domainName = typeof domain === "string" && domain.trim() !== "" ? domain.trim() : undefined;
  let libraries = input.libraries;
  if (scope === "global") libraries = libraries.filter((library) => library.location === "global");
  else if (scope === "profile")
    libraries = libraries.filter((library) => library.location === "profile");
  else if (scope === "self") libraries = libraries.filter((library) => library.location === "self");
  else if (scope === "domain") {
    if (domainName === undefined) return [];
    libraries = libraries.filter((library) => library.location === domainName);
  }
  if (domainName !== undefined && scope !== "domain") {
    libraries = libraries.filter((library) => library.location === domainName);
  }
  return libraries;
}

export function entryUsage(entry: DreamEntrySnapshot): {
  used: boolean;
  stale: boolean;
  now: number;
} {
  const now = Date.now();
  const used = entry.injections > 0 || entry.reads > 0 || entry.lists > 0;
  let stale = false;
  if (entry.lastUsedAt !== undefined) {
    const usedAt = Date.parse(entry.lastUsedAt);
    if (Number.isFinite(usedAt) && now - usedAt > STALE_MS) stale = true;
  }
  return { used, stale, now };
}

export function domainLabel(location: string): string {
  return location === "global" || location === "self" || location === "profile"
    ? location
    : `domain ${location}`;
}

export function domainDefaults(input: DreamRunInput): {
  description: number;
  body: number;
  index: number;
  injection: number;
} {
  return {
    description: input.descriptionLimit ?? 200,
    body: input.bodyLimit ?? 4_000,
    index: input.indexCharLimit ?? 4_000,
    injection: input.injectionCharLimit ?? 24_000,
  };
}

/** Maximum length of one compact bundle-operation summary line. */
export const DREAM_OPERATION_ROW_MAX_CHARS = 200;

function compactOperationField(text: string, maxChars: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= maxChars ? oneLine : `${oneLine.slice(0, Math.max(0, maxChars - 1))}…`;
}

/**
 * One bounded summary line per bundle operation for dream_list_candidates:
 * action, target, category, name and description, never a long JSON dump.
 */
export function compactOperationRow(operation: BundleOperation): string {
  const isDomain = operation.action === "create_domain" || operation.action === "update_domain";
  const location =
    operation.action === "create_domain" || operation.action === "update_domain"
      ? operation.name
      : operation.scope === "global" || operation.scope === "profile"
        ? operation.scope
        : domainLabel(operation.domain ?? "self");
  const target = isDomain ? location : `${location}:${operation.name}`;
  const category =
    "category" in operation
      ? ` category=${compactOperationField(String(operation.category), 20)}`
      : "";
  const description =
    "description" in operation && operation.description !== undefined
      ? ` description=${JSON.stringify(compactOperationField(operation.description, 60))}`
      : "";
  const line = `  - action=${operation.action} target=${compactOperationField(target, 60)}${category} name=${JSON.stringify(compactOperationField(operation.name, 60))}${description}`;
  return line.length <= DREAM_OPERATION_ROW_MAX_CHARS
    ? line
    : `${line.slice(0, DREAM_OPERATION_ROW_MAX_CHARS - 1)}…`;
}

export function formatLastDream(input: DreamRunInput): string {
  const last = input.lastDream;
  if (last === undefined) return "none";
  const parts = [last.outcome];
  if (last.finishedAt !== undefined) parts.push(`at ${last.finishedAt}`);
  if (last.model !== undefined) parts.push(`model=${last.model}`);
  if (last.reportPath !== undefined) parts.push(`report=${last.reportPath}`);
  if (last.error !== undefined) parts.push(`error=${last.error}`);
  return parts.join(" · ");
}

export function refusedDocRead(requested: string, input: DreamRunInput): string {
  const instructionRoot = input.agentDir === undefined ? "(agentDir unavailable)" : input.agentDir;
  return `Refused path "${requested}". dream_read_doc reads only project-relative README*.md, AGENTS.md and docs/**/*.md, or absolute user instruction files under ${instructionRoot} (AGENTS.md, its parent AGENTS.md and the extra context directory loaded from settings.json, default context/).`;
}

export class DreamInvestigationTools extends DreamToolboxGroup {
  searchMemories(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, {}, async () => {
      const input = this.input;
      const libraries = selectedLibraries(input, args.scope, args.domain);
      if (libraries.length === 0) {
        return textResult(
          typeof args.domain === "string" && args.domain.trim() !== ""
            ? `No accessible library for domain "${args.domain.trim()}". Use dream_list_domains to see defined domains and dream_project_context for active ones.`
            : "No accessible memory libraries.",
          true,
        );
      }
      const queries = requestedQueries(args.query, args.queries);
      const category = typeof args.category === "string" ? args.category : undefined;
      const provenance = typeof args.provenance === "string" ? args.provenance : undefined;
      const usage = typeof args.usage === "string" ? args.usage : "any";
      const since = parseDateArg(args.since, "since");
      const before = parseDateArg(args.before, "before");
      if (typeof since === "object" || typeof before === "object") {
        return textResult(
          (typeof since === "object" ? since.error : (before as { error: string }).error) ??
            "invalid date filter",
          true,
        );
      }
      const limit = clampLimit(args.limit, DEFAULT_LIMIT, MAX_LIMIT);
      const offset = clampOffset(args.offset);
      const candidates: { library: DreamLibrarySnapshot; entry: DreamEntrySnapshot }[] = [];
      for (const library of libraries) {
        for (const entry of library.entries) {
          if (category !== undefined && entry.category !== category) continue;
          if (provenance !== undefined && entry.provenance !== provenance) continue;
          const usageInfo = entryUsage(entry);
          if (usage === "used" && !usageInfo.used) continue;
          if (usage === "never" && usageInfo.used) continue;
          if (since !== undefined || before !== undefined) {
            const stamp = Date.parse(entry.modifiedAt ?? entry.createdAt ?? "");
            if (!Number.isFinite(stamp)) continue;
            if (since !== undefined && stamp < (since as number)) continue;
            if (before !== undefined && stamp > (before as number)) continue;
          }
          candidates.push({ library, entry });
        }
      }
      candidates.sort(
        (left, right) =>
          left.library.location.localeCompare(right.library.location) ||
          left.entry.name.localeCompare(right.entry.name),
      );
      const batches = queries.length === 0 ? [undefined] : queries;
      const sections = batches.map((rawQuery) => {
        const query = rawQuery?.toLowerCase();
        const matches =
          query === undefined
            ? candidates
            : candidates.filter(({ entry }) => {
                const haystack = `${entry.name}\n${entry.description}\n${entry.body}`.toLowerCase();
                return query.split(/\s+/).every((term) => haystack.includes(term));
              });
        const seenEntries = new Set<string>();
        const uniqueMatches = matches.filter(({ library, entry }) => {
          const key = `${library.location}\u0000${entry.name}`;
          if (seenEntries.has(key)) return false;
          seenEntries.add(key);
          return true;
        });
        const page = uniqueMatches.slice(offset, offset + limit);
        const lines = [
          `memory matches: total=${uniqueMatches.length} offset=${offset} limit=${limit} returned=${page.length}`,
          ...page.map(({ library, entry }) => {
            const usageInfo = entryUsage(entry);
            return `- [${domainLabel(library.location)}] ${entry.name} (category=${entry.category}, provenance=${entry.provenance}, usage=${entry.injections + entry.reads + entry.lists}${usageInfo.used ? "" : ", never used"}${usageInfo.stale ? ", stale" : ""}, modified=${entry.modifiedAt ?? entry.createdAt ?? "unknown"}): ${entry.description.replace(/\s+/g, " ").trim()}`;
          }),
        ];
        if (matches.length === 0) lines.push("(no matching entries)");
        const body = lines.join("\n");
        return batches.length > 1 && rawQuery !== undefined
          ? `query "${rawQuery}":\n${body}`
          : body;
      });
      return textResult(sections.join("\n\n"));
    });
  }

  readMemory(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, {}, async () => {
      const input = this.input;
      const location = typeof args.location === "string" ? args.location.trim() : "";
      const name = typeof args.name === "string" ? args.name.trim() : "";
      if (location === "" || name === "") {
        return textResult("dream_read_memory requires location and name.", true);
      }
      const library = input.libraries.find((candidate) => candidate.location === location);
      if (library === undefined) {
        return textResult(
          `Location "${location}" is not an accessible library for this dream. Use dream_list_domains or dream_project_context to see accessible libraries.`,
          true,
        );
      }
      const entry = library.entries.find((candidate) => candidate.name === name);
      if (entry === undefined) {
        const suggestions = library.entries
          .filter((candidate) => candidate.name.toLowerCase().includes(name.toLowerCase()))
          .slice(0, 5)
          .map((candidate) => candidate.name);
        return textResult(
          `No entry named "${name}" in ${domainLabel(location)}.${suggestions.length > 0 ? ` Similar names: ${suggestions.join(", ")}` : ""}`,
          true,
        );
      }
      const usageInfo = entryUsage(entry);
      return textResult(
        [
          `name: ${entry.name}`,
          `location: ${location} (${domainLabel(entry.location)})`,
          `category: ${entry.category}`,
          `provenance: ${entry.provenance}`,
          `description: ${entry.description}`,
          `createdAt: ${entry.createdAt ?? "unknown"}`,
          `modifiedAt: ${entry.modifiedAt ?? "unknown"}`,
          `usage: injections=${entry.injections} reads=${entry.reads} lists=${entry.lists} lastUsedAt=${entry.lastUsedAt ?? "never"}${usageInfo.stale ? " (stale)" : ""}`,
          "body:",
          entry.body,
        ].join("\n"),
      );
    });
  }

  searchCaptures(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, {}, async () => {
      const input = this.input;
      const rawScope = typeof args.scope === "string" ? args.scope.trim() : "";
      const scope = rawScope === "" ? "window" : rawScope;
      if (scope !== "window" && scope !== "history") {
        return textResult(
          `Invalid scope "${rawScope}". Use scope=window (default, frozen scan window) or scope=history (all recorded captures).`,
          true,
        );
      }
      if (scope === "history" && input.mode === "light") {
        return textResult(
          "scope=history is unavailable in light session-end mode; use scope=window for the frozen scan window.",
          true,
        );
      }
      const query =
        typeof args.query === "string" && args.query.trim() !== ""
          ? args.query.trim().toLowerCase()
          : undefined;
      const kind = typeof args.kind === "string" ? args.kind : undefined;
      const sessionId = typeof args.sessionId === "string" ? args.sessionId : undefined;
      const toolName = typeof args.toolName === "string" ? args.toolName : undefined;
      const path = typeof args.path === "string" ? args.path.toLowerCase() : undefined;
      const status = typeof args.status === "string" ? args.status : "all";
      const since = parseDateArg(args.since, "since");
      const before = parseDateArg(args.before, "before");
      if (typeof since === "object" || typeof before === "object") {
        return textResult(
          (typeof since === "object" ? since.error : (before as { error: string }).error) ??
            "invalid date filter",
          true,
        );
      }
      const defaultLimit =
        scope === "window" && input.windowIds.size > 0
          ? Math.min(input.windowIds.size, MAX_LIMIT)
          : DEFAULT_LIMIT;
      const limit = clampLimit(args.limit, defaultLimit, MAX_LIMIT);
      const offset = clampOffset(args.offset);
      const activeIds = input.activeCaptureIds;
      const matches: { record: CaptureRecord; archived: boolean }[] = [];
      for (const record of input.history) {
        const archived = activeIds === undefined ? false : !activeIds.has(record.id);
        if (scope === "window" && !input.windowIds.has(record.id)) continue;
        if (status === "active" && archived) continue;
        if (status === "archive" && !archived) continue;
        if (kind !== undefined && record.kind !== kind) continue;
        if (sessionId !== undefined && record.sessionId !== sessionId) continue;
        if (record.createdAt) {
          const stamp = Date.parse(record.createdAt);
          if (since !== undefined && stamp < (since as number)) continue;
          if (before !== undefined && stamp > (before as number)) continue;
        }
        if (toolName !== undefined && record.tool?.name !== toolName) continue;
        if (path !== undefined && !(record.tool?.path ?? "").toLowerCase().includes(path)) continue;
        if (query !== undefined) {
          const haystack = [
            record.text ?? "",
            record.thinking ?? "",
            record.tool?.name ?? "",
            record.tool?.path ?? "",
            record.tool?.target ?? "",
            record.tool?.error ?? "",
          ]
            .join("\n")
            .toLowerCase();
          if (!query.split(/\s+/).every((term) => haystack.includes(term))) continue;
        }
        matches.push({ record, archived });
      }
      matches.sort(
        (left, right) =>
          left.record.createdAt.localeCompare(right.record.createdAt) ||
          left.record.id.localeCompare(right.record.id),
      );
      const page = matches.slice(offset, offset + limit);
      const lines = [
        `capture matches: scope=${scope}${scope === "window" ? ` (frozen scan window: ${input.window.length} records)` : " (all active and archived captures)"} total=${matches.length} offset=${offset} limit=${limit} returned=${page.length}`,
        ...page.map(({ record, archived }) => {
          const detail =
            record.kind === "tool"
              ? `tool=${record.tool?.name ?? "unknown"} outcome=${record.tool?.outcome ?? "unknown"}${record.tool?.path === undefined ? "" : ` path=${record.tool.path}`}${record.tool?.error === undefined ? "" : ` error=${record.tool.error}`}`
              : (() => {
                  const text = (record.text ?? record.thinking ?? "")
                    .replace(/\s+/g, " ")
                    .slice(0, 200);
                  return `text=${JSON.stringify(text)}${(record.text ?? record.thinking ?? "").length > 200 ? " (truncated)" : ""}`;
                })();
          return `- ${record.id} [${archived ? "archive" : "active"}] ${record.createdAt} kind=${record.kind} session=${record.sessionId} ${detail}`;
        }),
      ];
      if (matches.length === 0) lines.push("(no matching captures)");
      return textResult(lines.join("\n"));
    });
  }

  readCapture(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, {}, async () => {
      const input = this.input;
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (id === "") return textResult("dream_read_capture requires an id.", true);
      const record = input.history.find((candidate) => candidate.id === id);
      if (record === undefined) {
        return textResult(
          `Unknown capture id "${id}" in this project's history. Use dream_search_captures to find ids.`,
          true,
        );
      }
      if (input.mode === "light" && !input.windowIds.has(record.id)) {
        return textResult(
          `Capture id "${id}" is outside this round's frozen scan window; light session-end mode reads only scan-window captures. Use dream_search_captures (scope=window) to find readable ids.`,
          true,
        );
      }
      const archived =
        input.activeCaptureIds === undefined ? false : !input.activeCaptureIds.has(record.id);
      return textResult(
        [
          `id: ${record.id}`,
          `status: ${archived ? "archive" : "active"}`,
          `kind: ${record.kind}`,
          `createdAt: ${record.createdAt}`,
          `sessionId: ${record.sessionId}`,
          `root: ${record.root}`,
          `cwd: ${record.cwd}`,
          ...(record.text === undefined ? [] : [`text: ${record.text}`]),
          ...(record.thinking === undefined ? [] : [`thinking: ${record.thinking}`]),
          ...(record.tool === undefined ? [] : [`tool: ${JSON.stringify(record.tool)}`]),
        ].join("\n"),
      );
    });
  }

  listCandidates(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, {}, async () => {
      const input = this.input;
      const status = typeof args.status === "string" ? args.status : "all";
      const limit = clampLimit(args.limit, DEFAULT_LIMIT, MAX_LIMIT);
      const offset = clampOffset(args.offset);
      const candidates: readonly ProvisionalCandidate[] =
        input.candidates ?? input.candidateSummaries;
      const bundles = input.proposalBundles ?? [];
      const rows: string[] = [];
      if (
        status === "all" ||
        status === "pending" ||
        status === "refused" ||
        status === "rejected"
      ) {
        for (const candidate of candidates) {
          if (status !== "all" && candidate.status !== status) continue;
          const target =
            candidate.scope === "global" || candidate.scope === "profile"
              ? candidate.scope
              : domainLabel(candidate.domain ?? "self");
          rows.push(
            `- ${candidate.id} [${candidate.status}] action=${candidate.action} target=${target}${candidate.category === undefined ? "" : ` category=${candidate.category}`} name=${JSON.stringify(candidate.name)} description=${JSON.stringify(candidate.description)}${candidate.reason === undefined ? "" : ` reason=${JSON.stringify(candidate.reason)}`} updated=${candidate.updatedAt}`,
          );
        }
        for (const bundle of bundles) {
          if (bundle.status === "withdrawn") continue;
          if (status !== "all" && bundle.status !== status) continue;
          const signature = bundleSignature(bundle.projectKey, bundle.summary, bundle.operations);
          rows.push(
            [
              `- ${bundle.id} [${bundle.status} bundle] signature=${signature} summary=${JSON.stringify(bundle.summary)} operations=${bundle.operations.length}${bundle.reason === undefined ? "" : ` reason=${JSON.stringify(bundle.reason)}`} updated=${bundle.updatedAt}`,
              ...bundle.operations.map(compactOperationRow),
            ].join("\n"),
          );
        }
      }
      if (status === "all" || status === "rejected" || status === "refused") {
        for (const rejection of input.recentRejections ?? []) {
          if (status !== "all" && rejection.outcome !== status) continue;
          const operations = rejection.operations
            .map((operation) => `${operation.action} ${operation.domain}:${operation.target}`)
            .join("; ");
          rows.push(
            `- ${rejection.id} [${rejection.outcome === "rejected" ? "rejected by user" : "refused by policy"}] signature=${rejection.signature} action=${rejection.action} target=${rejection.target} domain=${rejection.domain} operations=${JSON.stringify(operations)}${rejection.code === undefined ? "" : ` code=${rejection.code} (${REJECTION_CODE_DESCRIPTIONS[rejection.code]})`}${rejection.note === undefined ? "" : ` note=${JSON.stringify(rejection.note)}`} at=${rejection.at}`,
          );
        }
      }
      if ((status === "all" || status === "quarantine") && input.quarantine !== undefined) {
        for (const record of input.quarantine) {
          rows.push(
            `- ${record.id} [quarantined] source=${record.source} rule=${record.rule} preview=${JSON.stringify(record.preview)} created=${record.createdAt}`,
          );
        }
      }
      const page = rows.slice(offset, offset + limit);
      const lines = [
        `candidates: total=${rows.length} offset=${offset} limit=${limit} returned=${page.length}`,
        ...page,
      ];
      if (rows.length === 0)
        lines.push(`(no candidates for status=${status}; pass status=all to list every state)`);
      return textResult(lines.join("\n"));
    });
  }

  findDuplicates(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, {}, async () => {
      const input = this.input;
      const libraries = selectedLibraries(input, args.scope, args.domain);
      const entries = libraries.flatMap((library) =>
        library.entries.map((entry) => ({ library, entry })),
      );
      const threshold = parseThreshold(args.threshold);
      const limit = clampLimit(args.limit, MAX_DUPLICATE_CLUSTERS, MAX_DUPLICATE_CLUSTERS);
      const clusters = clusterDuplicates(
        entries.map((item) => item.entry),
        threshold,
      );
      const formatted = clusters
        .map((cluster) => {
          const members = cluster.members
            .map((index) => entries[index])
            .filter(
              (
                value,
              ): value is {
                library: DreamLibrarySnapshot;
                entry: DreamEntrySnapshot;
              } => value !== undefined,
            );
          const memberLines = members
            .map(({ library, entry }) => `${domainLabel(library.location)}: ${entry.name}`)
            .sort();
          const edgeLines = cluster.edges.flatMap((edge) => {
            const left = entries[edge.a];
            const right = entries[edge.b];
            if (left === undefined || right === undefined) return [];
            const similarity = Math.round(edge.similarity * 100) / 100;
            return [
              `  - ${domainLabel(left.library.location)}: ${left.entry.name} ~ ${domainLabel(right.library.location)}: ${right.entry.name} ~ ${similarity} (${edge.reason})`,
            ];
          });
          return {
            sortKey: members
              .map(({ library, entry }) => `${library.location}:${entry.name}`)
              .sort()
              .join("|"),
            lines: [
              `- cluster (size=${members.length}, max similarity=${Math.round(cluster.maxSimilarity * 100) / 100}): ${memberLines.join("; ")}`,
              ...edgeLines,
            ],
          };
        })
        .sort((left, right) => left.sortKey.localeCompare(right.sortKey))
        .slice(0, limit);
      const lines = [
        `duplicate clusters: total=${clusters.length} returned=${formatted.length} threshold=${threshold}`,
        ...formatted.flatMap((cluster) => cluster.lines),
      ];
      if (clusters.length === 0) lines.push("(no duplicate clusters at this threshold)");
      return textResult(lines.join("\n"));
    });
  }

  memoryStats(state: DreamToolRunState): Promise<ToolExecutionResult> {
    return this.execute(state, {}, {}, async () => {
      const input = this.input;
      const lines = ["memory stats:"];
      for (const library of input.libraries) {
        let injections = 0;
        let reads = 0;
        let lists = 0;
        let neverUsed = 0;
        let stale = 0;
        const byCategory = new Map<string, number>();
        const byProvenance = new Map<string, number>();
        for (const entry of library.entries) {
          injections += entry.injections;
          reads += entry.reads;
          lists += entry.lists;
          const usageInfo = entryUsage(entry);
          if (!usageInfo.used) neverUsed += 1;
          if (usageInfo.stale) stale += 1;
          byCategory.set(entry.category, (byCategory.get(entry.category) ?? 0) + 1);
          byProvenance.set(entry.provenance, (byProvenance.get(entry.provenance) ?? 0) + 1);
        }
        const percent =
          library.indexLimit > 0 ? Math.round((library.indexUsage / library.indexLimit) * 100) : 0;
        lines.push(
          `- ${domainLabel(library.location)}: entries=${library.entries.length}, index=${library.indexUsage}/${library.indexLimit} (${percent}%), injections=${injections}, reads=${reads}, lists=${lists}, neverUsed=${neverUsed}, stale=${stale}, categories=${JSON.stringify(Object.fromEntries([...byCategory.entries()].sort()))}, provenance=${JSON.stringify(Object.fromEntries([...byProvenance.entries()].sort()))}`,
        );
      }
      if (input.libraries.length === 0) lines.push("- (no accessible memory libraries)");
      const catalog = input.domainCatalog ?? [];
      if (catalog.length > 0) {
        const active = catalog.filter((domain) => domain.active).length;
        const totalEntries = catalog.reduce((sum, domain) => sum + domain.entries, 0);
        lines.push(
          `- domain coverage: defined=${catalog.length}, active=${active}, inactive=${catalog.length - active}, sharedEntries=${totalEntries}`,
        );
        const unusedDomains = catalog
          .filter((domain) => domain.entries === 0)
          .map((domain) => domain.name);
        if (unusedDomains.length > 0) lines.push(`- empty domains: ${unusedDomains.join(", ")}`);
      } else {
        lines.push("- domain coverage: domain catalog unavailable");
      }
      return textResult(lines.join("\n"));
    });
  }

  listDomains(state: DreamToolRunState): Promise<ToolExecutionResult> {
    return this.execute(state, {}, {}, async () => {
      const input = this.input;
      const limits = domainDefaults(input);
      const catalog: readonly DreamDomainSnapshot[] =
        input.domainCatalog ??
        input.definedDomains.map((name) => ({
          name,
          active: input.activeDomains.includes(name),
          default: false,
          builtIn: false,
          entries: 0,
          indexUsage: 0,
          indexLimit: limits.index,
        }));
      const lines = [
        `shared domains defined: ${catalog.length} (active in this project: ${input.activeDomains.length})`,
        ...catalog.map((domain) => {
          const flags = [
            domain.active ? "active" : "inactive",
            ...(domain.default ? ["default"] : []),
            ...(domain.builtIn ? ["built-in"] : []),
            ...(domain.detected === true
              ? [
                  `detected${domain.detectedReason === undefined ? "" : `: ${domain.detectedReason}`}`,
                ]
              : []),
            ...(domain.configuredDetector === undefined
              ? []
              : [`configured detector: ${domain.configuredDetector}`]),
          ].join(", ");
          return `- ${domain.name} [${flags}] entries=${domain.entries} index=${domain.indexUsage}/${domain.indexLimit}${domain.description === undefined ? "" : ` — ${domain.description}`}${domain.error === undefined ? "" : ` (unreadable: ${domain.error})`}`;
        }),
      ];
      if (catalog.length === 0) lines.push("- (no shared domains defined)");
      lines.push(
        `budget: indexLimit=${limits.index}, descriptionLimit=${limits.description}, bodyLimit=${limits.body}, injectionLimit=${limits.injection} characters`,
      );
      lines.push(
        `Inactive domains cannot receive entries in this round; only active shared domains are writable proposal targets (active: ${input.activeDomains.length === 0 ? "(none)" : input.activeDomains.join(", ")}). Defined inactive domains may only be proposed as pending later.`,
      );
      return textResult(lines.join("\n"));
    });
  }

  projectContext(state: DreamToolRunState): Promise<ToolExecutionResult> {
    return this.execute(state, {}, {}, async () => {
      const input = this.input;
      const limits = domainDefaults(input);
      const lastCapture = input.history.at(-1);
      const checkpoint = input.checkpoint;
      const findings = renderDreamFindings(input.findings, input.mode);
      const scanWindow = describeScanWindow(
        input.window,
        input.captureWindow ?? DEFAULT_CAPTURE_WINDOW,
        input.outsideWindow,
      );
      const lines = [
        `projectKey: ${input.projectKey}`,
        `projectRoot: ${input.projectRoot}`,
        `activeDomains: ${input.activeDomains.length === 0 ? "(none)" : input.activeDomains.join(", ")}`,
        `definedSharedDomains: ${(input.domainCatalog ?? []).map((domain) => domain.name).join(", ") || "(none)"}`,
        `limits: description=${limits.description}, body=${limits.body}, index=${limits.index}, injection=${limits.injection}`,
        `scanWindowBoundary: ${scanWindow}`,
        `captures: totalRecorded=${input.history.length}, scanWindow=${input.window.length}, outsideWindow=${input.outsideWindow}, active=${input.activeCaptureIds?.size ?? "unknown"}, lastCaptureAt=${lastCapture?.createdAt ?? "(none)"}`,
        `deterministicFindings:${findings.length === 0 ? " (none)" : ""}`,
        ...findings,
        `dreamCheckpoint: rounds=${checkpoint.rounds}, lastSuccessAt=${checkpoint.lastSuccessAt ?? "(never)"}, updatedAt=${checkpoint.updatedAt}`,
        `candidatePool: ${input.candidates === undefined ? input.candidateSummaries.length : input.candidates.length} active candidate(s), ${input.proposalBundles?.length ?? 0} proposal bundle(s)${input.quarantine === undefined ? "" : `, ${input.quarantine.length} quarantine record(s)`}`,
        `lastDream: ${formatLastDream(input)}`,
      ];
      return textResult(lines.join("\n"));
    });
  }

  searchDocs(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, {}, async () => {
      const input = this.input;
      const queries = requestedQueries(args.query, args.queries);
      if (queries.length === 0)
        return textResult(
          "dream_search_docs requires a non-empty query or at least one non-empty queries entry.",
          true,
        );
      const limit = clampLimit(args.limit, DOC_DEFAULT_LIMIT, DOC_MAX_LIMIT);
      const offset = clampOffset(args.offset);
      const sources = await collectCachedDocumentationSources(
        state.documentationCache,
        input.projectRoot,
        input.agentDir,
      );
      const snapshots: { path: string; lines: readonly string[] }[] = [];
      for (const source of sources) {
        const snapshot = await loadDocumentationFile(state.documentationCache, source);
        if (snapshot === undefined) continue;
        snapshots.push({ path: source.path, lines: snapshot.lines });
      }
      const sections = queries.map((rawQuery) => {
        const terms = rawQuery
          .toLowerCase()
          .split(/\s+/)
          .filter((term) => term.length > 0);
        const matches: { path: string; line: number; text: string }[] = [];
        for (const snapshot of snapshots) {
          for (const [index, line] of snapshot.lines.entries()) {
            const lowered = line.toLowerCase();
            if (!terms.every((term) => lowered.includes(term))) continue;
            matches.push({
              path: snapshot.path,
              line: index + 1,
              text: line.trim().slice(0, 300),
            });
          }
        }
        const page = matches.slice(offset, offset + limit);
        const lines = [
          `doc matches: total=${matches.length} offset=${offset} limit=${limit} returned=${page.length} (read-only: repository docs and user instruction files)`,
          ...page.map((match) => `- ${match.path}:${match.line}: ${match.text}`),
        ];
        if (matches.length === 0)
          lines.push("(no matching project docs or user instruction files)");
        const body = lines.join("\n");
        return queries.length > 1 ? `query "${rawQuery}":\n${body}` : body;
      });
      return textResult(sections.join("\n\n"));
    });
  }

  readDoc(state: DreamToolRunState, args: Record<string, unknown>): Promise<ToolExecutionResult> {
    return this.execute(state, args, {}, async () => {
      const input = this.input;
      const requested = typeof args.path === "string" ? args.path.trim() : "";
      if (requested === "")
        return textResult(
          "dream_read_doc requires a project-relative or instruction-file absolute path.",
          true,
        );
      const sources = await collectCachedDocumentationSources(
        state.documentationCache,
        input.projectRoot,
        input.agentDir,
      );
      let source: DocumentationSource | undefined;
      if (isAbsolute(requested)) {
        const candidate = resolve(requested);
        const info = await lstat(candidate).catch(() => undefined);
        if (info === undefined) {
          return textResult(`Document "${requested}" does not exist.`, true);
        }
        if (info.isSymbolicLink()) return textResult(refusedDocRead(requested, input), true);
        const real = await realpath(candidate).catch(() => undefined);
        if (real !== undefined) {
          source = sources.find((item) => item.kind === "instruction" && item.file === real);
        }
        if (source === undefined) return textResult(refusedDocRead(requested, input), true);
      } else {
        const rel = requested.split("\\").join("/");
        if (rel === "" || rel.startsWith("/") || rel.split("/").includes("..")) {
          return textResult(refusedDocRead(requested, input), true);
        }
        const root = await realpath(resolve(input.projectRoot)).catch(() =>
          resolve(input.projectRoot),
        );
        const candidate = resolve(root, rel);
        const info = await lstat(candidate).catch(() => undefined);
        if (info === undefined) {
          return textResult(
            `Document "${requested}" does not exist or is outside the project root.`,
            true,
          );
        }
        if (info.isSymbolicLink()) return textResult(refusedDocRead(requested, input), true);
        const real = await insideRoot(root, candidate);
        if (real === undefined) return textResult(refusedDocRead(requested, input), true);
        source = sources.find((item) => item.kind === "project" && item.file === real);
        if (source === undefined) return textResult(refusedDocRead(requested, input), true);
      }
      const actualPath = source.path;
      const snapshot = await loadDocumentationFile(state.documentationCache, source);
      if (snapshot === undefined) {
        const info = await stat(source.file).catch(() => undefined);
        if (info === undefined || !info.isFile()) {
          return textResult(`Document "${actualPath}" is not a readable file.`, true);
        }
        if (info.size > DOC_MAX_FILE_BYTES) {
          return textResult(
            `Document "${actualPath}" is too large to read here (${info.size} bytes, limit ${DOC_MAX_FILE_BYTES}).`,
            true,
          );
        }
        return textResult(`Cannot read document "${actualPath}".`, true);
      }
      const allLines = snapshot.lines;
      const offset =
        typeof args.offset === "number" && Number.isFinite(args.offset)
          ? Math.max(1, Math.floor(args.offset))
          : 1;
      if (offset > allLines.length) {
        return textResult(
          `document: ${actualPath} has ${allLines.length} line(s); offset ${offset} is past the end. Use offset 1-${allLines.length} or omit offset.`,
          true,
        );
      }
      const limit = clampLimit(args.limit, DOC_READ_DEFAULT_LINES, DOC_READ_MAX_LINES);
      const slice = allLines.slice(offset - 1, offset - 1 + limit);
      let text = slice.map((line, index) => `${offset + index}│${line}`).join("\n");
      if (text.length > DOC_READ_MAX_CHARS) {
        text = `${text.slice(0, DOC_READ_MAX_CHARS)}\n... (truncated at ${DOC_READ_MAX_CHARS} characters; narrow with offset/limit)`;
      }
      return textResult(
        `document: ${actualPath} (lines ${offset}-${offset + slice.length - 1} of ${allLines.length})\n${text}`,
      );
    });
  }
  readGuide(state: DreamToolRunState, args: Record<string, unknown>): Promise<ToolExecutionResult> {
    return this.execute(state, args, {}, async () => {
      const topic = typeof args.topic === "string" ? args.topic.trim() : "";
      if (topic === "") {
        return textResult(`available dream guides: ${DREAM_GUIDE_TOPICS.join(", ")}`);
      }
      if (!isDreamGuideTopic(topic)) {
        return textResult(
          `unknown dream guide topic "${topic}"; available topics: ${DREAM_GUIDE_TOPICS.join(", ")}`,
          true,
        );
      }
      const limits = domainDefaults(this.input);
      return textResult(
        buildDreamGuide(topic, {
          bodyLimit: limits.body,
          ...(this.input.mode === undefined ? {} : { mode: this.input.mode }),
        }),
      );
    });
  }
}
