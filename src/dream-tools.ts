/**
 * Read-only dream investigation tools and the domain/context snapshot they
 * query. Tools are registered as a pi-durable extension for the dream
 * conversation; they never write memory, config, or durable state.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Extension, ToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";
import { Type } from "typebox";
import type { CaptureRecord } from "./capture-store.js";
import {
  DREAM_STALE_DAYS,
  DREAM_TOOL_NAMES,
  type DreamDomainSnapshot,
  type DreamEntrySnapshot,
  type DreamLibrarySnapshot,
  type DreamRunInput,
} from "./dream.js";

import type { ProvisionalCandidate } from "./provisional-store.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const DOC_DEFAULT_LIMIT = 10;
const DOC_MAX_LIMIT = 20;
const DOC_READ_DEFAULT_LINES = 200;
const DOC_READ_MAX_LINES = 400;
const DOC_READ_MAX_CHARS = 40_000;
const DOC_MAX_FILE_BYTES = 512 * 1024;
const DEFAULT_DUPLICATE_THRESHOLD = 0.6;
const MAX_DUPLICATE_CLUSTERS = 20;
const STALE_MS = DREAM_STALE_DAYS * 24 * 60 * 60 * 1_000;

/** Mutable per-run view the tools read; set before each dream executor run. */
export interface DreamToolState {
  current?: DreamRunInput;
}

type TextToolResult = ToolExecutionResult & { readonly isError?: boolean };

function textResult(text: string, isError = false): TextToolResult {
  return {
    output: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
  };
}

function asTextBlock(message: string): string {
  return message;
}

function clampLimit(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

function clampOffset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function parseDateArg(value: unknown, label: string): number | undefined | { error: string } {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") return { error: `${label} must be an ISO date string` };
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return { error: `${label} is not a valid date: ${value}` };
  return parsed;
}

function parseThreshold(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_DUPLICATE_THRESHOLD;
  return Math.min(1, Math.max(0.1, value));
}

function selectedLibraries(
  input: DreamRunInput,
  scope: unknown,
  domain: unknown,
): readonly DreamLibrarySnapshot[] {
  const domainName = typeof domain === "string" && domain.trim() !== "" ? domain.trim() : undefined;
  let libraries = input.libraries;
  if (scope === "global") libraries = libraries.filter((library) => library.location === "global");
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

function entryUsage(entry: DreamEntrySnapshot): { used: boolean; stale: boolean; now: number } {
  const now = Date.now();
  const used = entry.injections > 0 || entry.reads > 0 || entry.lists > 0;
  let stale = false;
  if (entry.lastUsedAt !== undefined) {
    const usedAt = Date.parse(entry.lastUsedAt);
    if (Number.isFinite(usedAt) && now - usedAt > STALE_MS) stale = true;
  }
  return { used, stale, now };
}

function domainLabel(location: string): string {
  return location === "global" || location === "self" ? location : `domain ${location}`;
}

function domainDefaults(input: DreamRunInput): {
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

function searchMemories(input: DreamRunInput, args: Record<string, unknown>) {
  const libraries = selectedLibraries(input, args.scope, args.domain);
  if (libraries.length === 0) {
    return textResult(
      typeof args.domain === "string" && args.domain.trim() !== ""
        ? `No accessible library for domain "${args.domain.trim()}". Use dream_list_domains to see defined domains and dream_project_context for active ones.`
        : "No accessible memory libraries.",
      true,
    );
  }
  const query =
    typeof args.query === "string" && args.query.trim() !== ""
      ? args.query.trim().toLowerCase()
      : undefined;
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
  const matches: { library: DreamLibrarySnapshot; entry: DreamEntrySnapshot }[] = [];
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
      if (query !== undefined) {
        const haystack = `${entry.name}\n${entry.description}\n${entry.body}`.toLowerCase();
        if (!query.split(/\s+/).every((term) => haystack.includes(term))) continue;
      }
      matches.push({ library, entry });
    }
  }
  matches.sort(
    (left, right) =>
      left.library.location.localeCompare(right.library.location) ||
      left.entry.name.localeCompare(right.entry.name),
  );
  const page = matches.slice(offset, offset + limit);
  const lines = [
    `memory matches: total=${matches.length} offset=${offset} limit=${limit} returned=${page.length}`,
    ...page.map(({ library, entry }) => {
      const usageInfo = entryUsage(entry);
      return `- [${domainLabel(library.location)}] ${entry.name} (category=${entry.category}, provenance=${entry.provenance}, usage=${entry.injections + entry.reads + entry.lists}${usageInfo.used ? "" : ", never used"}${usageInfo.stale ? ", stale" : ""}, modified=${entry.modifiedAt ?? entry.createdAt ?? "unknown"}): ${entry.description}`;
    }),
  ];
  if (matches.length === 0) lines.push("(no matching entries)");
  return textResult(lines.join("\n"));
}

function readMemory(input: DreamRunInput, args: Record<string, unknown>) {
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
}

function searchCaptures(input: DreamRunInput, args: Record<string, unknown>) {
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
  const limit = clampLimit(args.limit, DEFAULT_LIMIT, MAX_LIMIT);
  const offset = clampOffset(args.offset);
  const activeIds = input.activeCaptureIds;
  const matches: { record: CaptureRecord; archived: boolean }[] = [];
  for (const record of input.history) {
    const archived = activeIds === undefined ? false : !activeIds.has(record.id);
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
    `capture matches: total=${matches.length} offset=${offset} limit=${limit} returned=${page.length}`,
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
}

function readCapture(input: DreamRunInput, args: Record<string, unknown>) {
  const id = typeof args.id === "string" ? args.id.trim() : "";
  if (id === "") return textResult("dream_read_capture requires an id.", true);
  const record = input.history.find((candidate) => candidate.id === id);
  if (record === undefined) {
    return textResult(
      `Unknown capture id "${id}" in this project's history. Use dream_search_captures to find ids.`,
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
}

function listCandidates(input: DreamRunInput, args: Record<string, unknown>) {
  const status = typeof args.status === "string" ? args.status : "all";
  const limit = clampLimit(args.limit, DEFAULT_LIMIT, MAX_LIMIT);
  const offset = clampOffset(args.offset);
  const candidates: readonly ProvisionalCandidate[] = input.candidates ?? input.candidateSummaries;
  const rows: string[] = [];
  if (status === "all" || status === "pending" || status === "refused") {
    for (const candidate of candidates) {
      if (status !== "all" && candidate.status !== status) continue;
      const target =
        candidate.scope === "global" ? "global" : domainLabel(candidate.domain ?? "self");
      rows.push(
        `- ${candidate.id} [${candidate.status}] action=${candidate.action} target=${target}${candidate.category === undefined ? "" : ` category=${candidate.category}`} name=${JSON.stringify(candidate.name)} description=${JSON.stringify(candidate.description)}${candidate.reason === undefined ? "" : ` reason=${JSON.stringify(candidate.reason)}`} updated=${candidate.updatedAt}`,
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
  if (rows.length === 0) lines.push("(no candidates)");
  return textResult(lines.join("\n"));
}

function entryTokens(entry: DreamEntrySnapshot): Set<string> {
  const text = `${entry.name} ${entry.description} ${entry.body}`.toLowerCase().normalize("NFKC");
  const tokens = new Set<string>();
  for (const token of text.split(/[^\p{L}\p{N}]+/u)) {
    if (token.length >= 2) tokens.add(token);
  }
  return tokens;
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 && right.size === 0) return 0;
  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection += 1;
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function normalizeNameKey(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function findDuplicates(input: DreamRunInput, args: Record<string, unknown>) {
  const libraries = selectedLibraries(input, args.scope, args.domain);
  const entries = libraries.flatMap((library) =>
    library.entries.map((entry) => ({ library, entry, tokens: entryTokens(entry) })),
  );
  const threshold = parseThreshold(args.threshold);
  const limit = clampLimit(args.limit, MAX_DUPLICATE_CLUSTERS, MAX_DUPLICATE_CLUSTERS);
  const parent = entries.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root] as number;
    let cursor = index;
    while (parent[cursor] !== cursor) {
      const next = parent[cursor] as number;
      parent[cursor] = root;
      cursor = next;
    }
    return root;
  };
  const union = (left: number, right: number): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot;
  };
  const edges = new Map<string, { a: number; b: number; similarity: number; reason: string }>();
  for (let left = 0; left < entries.length; left += 1) {
    for (let right = left + 1; right < entries.length; right += 1) {
      const leftEntry = entries[left];
      const rightEntry = entries[right];
      if (leftEntry === undefined || rightEntry === undefined) continue;
      const sameName =
        normalizeNameKey(leftEntry.entry.name) === normalizeNameKey(rightEntry.entry.name);
      const similarity = sameName ? 1 : jaccard(leftEntry.tokens, rightEntry.tokens);
      if (similarity < threshold) continue;
      union(left, right);
      edges.set(`${left}:${right}`, {
        a: left,
        b: right,
        similarity: Math.round(similarity * 100) / 100,
        reason: sameName ? "same normalized name" : "token overlap",
      });
    }
  }
  const groups = new Map<number, number[]>();
  for (let index = 0; index < entries.length; index += 1) {
    const root = find(index);
    const group = groups.get(root);
    if (group === undefined) groups.set(root, [index]);
    else group.push(index);
  }
  const clusters = [...groups.values()].filter((group) => group.length > 1);
  const formatted = clusters
    .map((group) => {
      const members = group
        .map((index) => entries[index])
        .filter(
          (
            value,
          ): value is {
            library: DreamLibrarySnapshot;
            entry: DreamEntrySnapshot;
            tokens: Set<string>;
          } => value !== undefined,
        );
      const memberLines = members
        .map(({ library, entry }) => `${domainLabel(library.location)}: ${entry.name}`)
        .sort();
      const topSimilarity = Math.max(
        ...group.flatMap((left) =>
          group
            .filter((right) => right > left)
            .map((right) => {
              const leftEntry = entries[left]?.entry;
              const rightEntry = entries[right]?.entry;
              if (leftEntry === undefined || rightEntry === undefined) return 0;
              return normalizeNameKey(leftEntry.name) === normalizeNameKey(rightEntry.name)
                ? 1
                : jaccard(entryTokens(leftEntry), entryTokens(rightEntry));
            }),
        ),
        0,
      );
      return {
        sortKey: members
          .map(({ library, entry }) => `${library.location}:${entry.name}`)
          .sort()
          .join("|"),
        lines: [
          `- cluster (size=${members.length}, max similarity=${Math.round(topSimilarity * 100) / 100}): ${memberLines.join("; ")}`,
          ...members.flatMap(({ library, entry }) =>
            [...edges.values()]
              .filter(
                (edge) =>
                  (entries[edge.a]?.entry === entry && entries[edge.b]?.entry !== entry) ||
                  (entries[edge.b]?.entry === entry && entries[edge.a]?.entry !== entry),
              )
              .map(
                (edge) =>
                  `  - ${domainLabel(library.location)}: ${entry.name} ~ ${edge.similarity} (${edge.reason})`,
              ),
          ),
        ],
      };
    })
    .sort((left, right) => left.sortKey.localeCompare(right.sortKey))
    .slice(0, limit);
  const lines = [
    `duplicate clusters: total=${clusters.length} returned=${Math.min(formatted.length, limit)} threshold=${threshold}`,
    ...formatted.flatMap((cluster) => cluster.lines),
  ];
  if (clusters.length === 0) lines.push("(no duplicate clusters at this threshold)");
  return textResult(lines.join("\n"));
}

function memoryStats(input: DreamRunInput) {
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
}

function listDomains(input: DreamRunInput) {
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
          ? [`detected${domain.detectedReason === undefined ? "" : `: ${domain.detectedReason}`}`]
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
}

function projectContext(input: DreamRunInput) {
  const limits = domainDefaults(input);
  const lastCapture = input.history.at(-1);
  const checkpoint = input.checkpoint;
  const lines = [
    `projectKey: ${input.projectKey}`,
    `projectRoot: ${input.projectRoot}`,
    `activeDomains: ${input.activeDomains.length === 0 ? "(none)" : input.activeDomains.join(", ")}`,
    `definedSharedDomains: ${(input.domainCatalog ?? []).map((domain) => domain.name).join(", ") || "(none)"}`,
    `limits: description=${limits.description}, body=${limits.body}, index=${limits.index}, injection=${limits.injection}`,
    `captures: totalRecorded=${input.history.length}, scanWindow=${input.windowIds.size}, outsideWindow=${input.outsideWindow}, active=${input.activeCaptureIds?.size ?? "unknown"}, lastCaptureAt=${lastCapture?.createdAt ?? "(none)"}`,
    `dreamCheckpoint: rounds=${checkpoint.rounds}, lastSuccessAt=${checkpoint.lastSuccessAt ?? "(never)"}, updatedAt=${checkpoint.updatedAt}`,
    `candidatePool: ${input.candidates === undefined ? input.candidateSummaries.length : input.candidates.length} active candidate(s)${input.quarantine === undefined ? "" : `, ${input.quarantine.length} quarantine record(s)`}`,
  ];
  return textResult(lines.join("\n"));
}

async function insideRoot(root: string, filePath: string): Promise<string | undefined> {
  try {
    const realRoot = await realpath(root);
    const realFile = await realpath(filePath);
    if (realFile === realRoot) return undefined;
    if (!realFile.startsWith(`${realRoot}${sep}`)) return undefined;
    return realFile;
  } catch {
    return undefined;
  }
}

function allowedDocRelative(rel: string): boolean {
  const normalized = rel.split("\\").join("/");
  if (
    normalized === "" ||
    normalized.startsWith("../") ||
    normalized === ".." ||
    isAbsolute(normalized)
  ) {
    return false;
  }
  if (normalized === "AGENTS.md" || /^README[^/]*\.md$/i.test(normalized)) return true;
  return normalized.startsWith("docs/") && normalized.toLowerCase().endsWith(".md");
}

async function collectDocFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  let rootNames: string[] = [];
  try {
    rootNames = await readdir(root);
  } catch {
    return files;
  }
  for (const name of rootNames) {
    if (name === "AGENTS.md" || /^README[^/]*\.md$/i.test(name)) {
      const full = join(root, name);
      const info = await stat(full).catch(() => undefined);
      if (info?.isFile()) files.push(full);
    }
  }
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) files.push(full);
    }
  };
  await walk(join(root, "docs"));
  return files
    .map((full) => full)
    .sort((left, right) => relative(root, left).localeCompare(relative(root, right)));
}

async function searchDocs(input: DreamRunInput, args: Record<string, unknown>) {
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
  if (query === "") return textResult("dream_search_docs requires a non-empty query.", true);
  const limit = clampLimit(args.limit, DOC_DEFAULT_LIMIT, DOC_MAX_LIMIT);
  const offset = clampOffset(args.offset);
  const root = resolve(input.projectRoot);
  const files = await collectDocFiles(root);
  const terms = query.split(/\s+/).filter((term) => term.length > 0);
  const matches: { rel: string; line: number; text: string }[] = [];
  for (const file of files) {
    const real = await insideRoot(root, file);
    if (real === undefined) continue;
    const info = await stat(real).catch(() => undefined);
    if (info === undefined || info.size > DOC_MAX_FILE_BYTES) continue;
    const content = await readFile(real, "utf8").catch(() => undefined);
    if (content === undefined) continue;
    const rel = relative(root, real).split("\\").join("/");
    if (!allowedDocRelative(rel)) continue;
    const lines = content.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      const lowered = line.toLowerCase();
      if (!terms.every((term) => lowered.includes(term))) continue;
      matches.push({ rel, line: index + 1, text: line.trim().slice(0, 300) });
    }
  }
  const page = matches.slice(offset, offset + limit);
  const lines = [
    `doc matches: total=${matches.length} offset=${offset} limit=${limit} returned=${page.length} (read-only: README, AGENTS.md, docs/**)`,
    ...page.map((match) => `- ${match.rel}:${match.line}: ${match.text}`),
  ];
  if (matches.length === 0) lines.push("(no matching project docs)");
  return textResult(lines.join("\n"));
}

async function readDoc(input: DreamRunInput, args: Record<string, unknown>) {
  const requested = typeof args.path === "string" ? args.path.trim() : "";
  if (requested === "") return textResult("dream_read_doc requires a project-relative path.", true);
  const rel = requested.split("\\").join("/");
  if (!allowedDocRelative(rel)) {
    return textResult(
      `Refused path "${requested}". dream_read_doc only reads project-root README*.md, AGENTS.md and docs/**/*.md files.`,
      true,
    );
  }
  const root = resolve(input.projectRoot);
  const candidate = resolve(root, rel);
  const real = await insideRoot(root, candidate);
  if (real === undefined) {
    return textResult(
      `Document "${requested}" does not exist or is outside the project root.`,
      true,
    );
  }
  const actualRel = relative(root, real).split("\\").join("/");
  if (!allowedDocRelative(actualRel) || basename(real) !== basename(candidate)) {
    return textResult(`Refused path "${requested}" after resolving the project root.`, true);
  }
  const info = await stat(real).catch(() => undefined);
  if (info === undefined || !info.isFile()) {
    return textResult(`Document "${requested}" is not a readable file.`, true);
  }
  if (info.size > DOC_MAX_FILE_BYTES) {
    return textResult(
      `Document "${actualRel}" is too large to read here (${info.size} bytes, limit ${DOC_MAX_FILE_BYTES}).`,
      true,
    );
  }
  const content = await readFile(real, "utf8").catch(() => undefined);
  if (content === undefined) return textResult(`Cannot read document "${actualRel}".`, true);
  const allLines = content.split(/\r?\n/);
  const offset =
    typeof args.offset === "number" && Number.isFinite(args.offset)
      ? Math.max(1, Math.floor(args.offset))
      : 1;
  const limit = clampLimit(args.limit, DOC_READ_DEFAULT_LINES, DOC_READ_MAX_LINES);
  const slice = allLines.slice(offset - 1, offset - 1 + limit);
  let text = slice.map((line, index) => `${offset + index}│${line}`).join("\n");
  if (text.length > DOC_READ_MAX_CHARS) {
    text = `${text.slice(0, DOC_READ_MAX_CHARS)}\n... (truncated at ${DOC_READ_MAX_CHARS} characters; narrow with offset/limit)`;
  }
  return textResult(
    `document: ${actualRel} (lines ${offset}-${offset + slice.length - 1} of ${allLines.length})\n${text}`,
  );
}

function withInput(
  state: DreamToolState,
  handler: (
    input: DreamRunInput,
    args: Record<string, unknown>,
  ) => string | ToolExecutionResult | Promise<ToolExecutionResult>,
): (args: Record<string, unknown>) => Promise<ToolExecutionResult> {
  return async (args: Record<string, unknown>) => {
    const input = state.current;
    if (input === undefined) {
      return textResult("Dream tools are unavailable outside an active dream run.", true);
    }
    try {
      const result = await handler(input, args);
      return typeof result === "string" ? textResult(asTextBlock(result)) : result;
    } catch (error) {
      return textResult(
        `Dream tool failed: ${error instanceof Error ? error.message : String(error)}`,
        true,
      );
    }
  };
}

function tool(
  name: string,
  description: string,
  parameters: unknown,
  execute: (args: Record<string, unknown>) => Promise<ToolExecutionResult>,
): ToolRegistration {
  return {
    name,
    description,
    parameters,
    execute: execute as unknown as ToolRegistration["execute"],
  } as unknown as ToolRegistration;
}

/** Build the read-only dream tool extension plus its tool registrations. */
export function createDreamToolExtension(state: DreamToolState): {
  extension: Extension;
  tools: ToolRegistration[];
} {
  const tools: ToolRegistration[] = [
    tool(
      DREAM_TOOL_NAMES.listDomains,
      "List every defined shared domain with description, active/default/built-in/detected state, entry count and index usage. Read-only.",
      Type.Object({}),
      withInput(state, (input) => listDomains(input)),
    ),
    tool(
      DREAM_TOOL_NAMES.projectContext,
      "Show the current dream project key and root, active domains, configured character limits, capture totals and the last dream checkpoint. Read-only.",
      Type.Object({}),
      withInput(state, (input) => projectContext(input)),
    ),
    tool(
      DREAM_TOOL_NAMES.searchMemories,
      "Search accessible memory libraries read-only, filtered by scope, domain, category, provenance, usage and modified time, with keyword matching and pagination. Returns metadata lines, not full bodies.",
      Type.Object({
        scope: Type.Optional(Type.String()),
        domain: Type.Optional(Type.String()),
        category: Type.Optional(Type.String()),
        provenance: Type.Optional(Type.String()),
        usage: Type.Optional(Type.String()),
        query: Type.Optional(Type.String()),
        since: Type.Optional(Type.String()),
        before: Type.Optional(Type.String()),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      }),
      withInput(state, (input, args) => searchMemories(input, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.readMemory,
      "Read one accessible memory entry by exact name and location (global, self, or an active shared domain), returning full body and metadata. Read-only.",
      Type.Object({ location: Type.String(), name: Type.String() }),
      withInput(state, (input, args) => readMemory(input, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.searchCaptures,
      "Search the current project's T0 captures read-only by keyword, kind, session, tool name, tool path, time range and active/archive status, with pagination. Returns short previews; use dream_read_capture for full text.",
      Type.Object({
        query: Type.Optional(Type.String()),
        kind: Type.Optional(Type.String()),
        sessionId: Type.Optional(Type.String()),
        toolName: Type.Optional(Type.String()),
        path: Type.Optional(Type.String()),
        status: Type.Optional(Type.String()),
        since: Type.Optional(Type.String()),
        before: Type.Optional(Type.String()),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      }),
      withInput(state, (input, args) => searchCaptures(input, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.readCapture,
      "Read one T0 capture record in full by id. Read-only.",
      Type.Object({ id: Type.String() }),
      withInput(state, (input, args) => readCapture(input, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.listCandidates,
      "List provisional dream candidates (pending or refused) and quarantine records to avoid duplicate or previously refused proposals, with status filtering and pagination. Read-only.",
      Type.Object({
        status: Type.Optional(Type.String()),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      }),
      withInput(state, (input, args) => listCandidates(input, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.findDuplicates,
      "Find deterministic duplicate or near-duplicate memory clusters across accessible libraries by normalized name and token overlap, with a similarity threshold. Read-only.",
      Type.Object({
        scope: Type.Optional(Type.String()),
        domain: Type.Optional(Type.String()),
        threshold: Type.Optional(Type.Number()),
        limit: Type.Optional(Type.Number()),
      }),
      withInput(state, (input, args) => findDuplicates(input, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.memoryStats,
      "Report per-library entry counts, index usage, injection/read/list totals, never-used and stale entries, never-used domain coverage. Read-only.",
      Type.Object({}),
      withInput(state, (input) => memoryStats(input)),
    ),
    tool(
      DREAM_TOOL_NAMES.searchDocs,
      "Search the current project's README*.md, AGENTS.md and docs/**/*.md files (including ADRs) read-only by keyword, with paginated line hits.",
      Type.Object({
        query: Type.String(),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      }),
      withInput(state, (input, args) => searchDocs(input, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.readDoc,
      "Read a project-root README*.md, AGENTS.md or docs/**/*.md file read-only with line numbers and offset/limit paging.",
      Type.Object({
        path: Type.String(),
        offset: Type.Optional(Type.Number()),
        limit: Type.Optional(Type.Number()),
      }),
      withInput(state, (input, args) => readDoc(input, args)),
    ),
  ];
  return {
    extension: { name: "pi-dual-mem-dream", tools },
    tools,
  };
}
