/**
 * Heuristic memory curation: deterministic, zero-model-call extraction of
 * candidate memories from the current user turn. It only proposes candidates
 * for the shared pending queue; it never writes to a memory library.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type ChangeLog, changeOriginFor } from "./changes.js";
import {
  DEFAULT_CURATE_HEURISTICS,
  DEFAULT_CURATE_MAX_PENDING,
  type DualMemConfig,
} from "./config.js";
import type { DomainStores, MemoryLocation } from "./domain-stores.js";
import {
  defaultDescription,
  ENTRY_NAME_LIMIT,
  type EntryRecord,
  firstSentence,
} from "./entry-file.js";
import type { EntryStore } from "./entry-store.js";
import { renderEntryIndexBlock } from "./entry-store.js";
import { foldToSingleLine, type MemoryCategory } from "./memory.js";
import type {
  PendingProvenance,
  PendingSource,
  PendingToolResult,
  PendingWrites,
} from "./pending.js";
import type { ProvenanceStore } from "./provenance.js";
import { hasSecretLikeString, QuarantineStore, scanTextForQuarantine } from "./quarantine.js";
import { resolveActiveDomains } from "./session-domains.js";

export interface CurateProposal {
  readonly scope: "global" | "domain";
  readonly domain?: string;
  readonly category: MemoryCategory;
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly evidence: string;
}

export interface AnalyzePromptOptions {
  readonly prompt: string;
  readonly activeDomains: readonly string[];
  readonly definedDomains: readonly string[];
  readonly descriptionLimit?: number;
}

export interface CurateMessage {
  readonly customType: string;
  readonly content: string;
  readonly display: boolean;
  readonly details?: unknown;
}

const CUSTOM_TYPE = "pi-dual-mem:candidate";

const CJK_CUES = [
  "\u8bb0\u4f4f",
  "\u8bb0\u5f97",
  "\u4ee5\u540e\u90fd",
  "\u4ee5\u540e\u522b",
  "\u522b\u518d",
  "\u7edf\u4e00\u7528",
  "\u6211\u4e60\u60ef",
  "\u6211\u559c\u6b22",
  "\u6211\u8ba8\u538c",
  "\u6c38\u8fdc",
  "\u4e00\u5f8b",
] as const;

const EN_CUES =
  /\b(?:always|never|from now on|remember|i prefer|i like|i hate|i usually|make it a rule)\b/;

const CJK_PREFERENCE_CUES = [
  "\u6211\u4e60\u60ef",
  "\u6211\u559c\u6b22",
  "\u6211\u8ba8\u538c",
] as const;

const EN_PREFERENCE_CUES = /\bi (?:prefer|like|hate|love|usually)\b/;

const CJK_GLOBAL_MARKERS = [
  "\u6240\u6709\u9879\u76ee",
  "\u4efb\u4f55\u9879\u76ee",
  "\u6bcf\u4e2a\u9879\u76ee",
  "\u6240\u6709\u4ed3\u5e93",
  "\u4efb\u4f55\u4ed3\u5e93",
  "\u6240\u6709\u673a\u5668",
  "\u8de8\u9879\u76ee",
  "\u5168\u5c40",
  "\u4e00\u5f8b",
  "\u6c38\u8fdc",
] as const;

const EN_GLOBAL_MARKERS =
  /\b(?:all projects?|every projects?|any projects?|across projects?|globally|global|always|never)\b/;

const CJK_TASK_MARKERS = [
  "\u8fd9\u6b21",
  "\u672c\u6b21",
  "\u5f53\u524d\u4efb\u52a1",
  "\u8fd9\u4e2a\u4efb\u52a1",
  "\u4e34\u65f6",
  "\u5e2e\u6211",
  "\u5e2e\u5fd9",
  "\u9ebb\u70e6",
  "\u6539\u4e00\u4e0b",
  "\u8dd1\u4e00\u4e0b",
  "\u770b\u4e00\u4e0b",
  "\u4fee\u6539\u4e00\u4e0b",
  "\u6267\u884c\u4e00\u4e0b",
] as const;

const EN_TASK_MARKERS =
  /\b(?:this time|this task|for now|right now|temporarily|just once|this run|in this session|help me|please (?:fix|change|update|run|add|remove|edit|check|write|create|delete))\b/;

const CJK_ROUTE_VERBS = [
  "\u8bb0\u8fdb",
  "\u8bb0\u5230",
  "\u8bb0\u5165",
  "\u5199\u5230",
  "\u5199\u5165",
  "\u5b58\u5230",
  "\u5b58\u5165",
  "\u653e\u8fdb",
  "\u653e\u5230",
  "\u5f52\u5230",
  "\u5f52\u5165",
  "\u52a0\u5230",
] as const;

const SHARED_DOMAIN_WORD = "\u5171\u4eab\u57df";
const DOMAIN_WORD = "\u57df";

function normalizeWidth(text: string): string {
  let result = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0xff01 && code <= 0xff5e) result += String.fromCodePoint(code - 0xfee0);
    else if (code === 0x3000) result += " ";
    else result += char;
  }
  return result;
}

function normalizeForChecks(text: string): string {
  return normalizeWidth(text).toLowerCase().replace(/\s+/g, " ");
}

/** Normalization used for duplicate matching: width, case, whitespace. */
export function normalizeForMatch(text: string): string {
  return normalizeForChecks(text).trim();
}

export { hasSecretLikeString };

function visiblePromptLines(prompt: string): string[] {
  const lines: string[] = [];
  let inFence = false;
  for (const line of prompt.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^\s*>/.test(line)) continue;
    lines.push(line);
  }
  return lines;
}

function maskSentence(text: string): string {
  let masked = text;
  masked = masked.replace(/`+[^`\n]*`+/g, " ");
  masked = masked.replace(/"[^"\n]{1,300}"/g, " ");
  masked = masked.replace(/\u201c[^\u201d\n]{1,300}\u201d/g, " ");
  masked = masked.replace(/\u2018[^\u2019\n]{1,300}\u2019/g, " ");
  masked = masked.replace(/\u300c[^\u300d\n]{1,300}\u300d/g, " ");
  masked = masked.replace(/\u300e[^\u300f\n]{1,300}\u300f/g, " ");
  masked = masked.replace(
    /(?:^|[\s([{,;])'[^'\n]{1,300}'(?=$|[\s)\]},.;!?])/g,
    (match) => match[0] ?? " ",
  );
  masked = masked.replace(/(?:[A-Za-z]:)?[^\s"'`]*[\\/][^\s"'`]*/g, " ");
  return masked;
}

function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const isBreak =
      char === "\u3002" ||
      char === "\uff01" ||
      char === "\uff1f" ||
      char === "!" ||
      char === "?" ||
      char === ";" ||
      char === "\uff1b" ||
      char === "\n" ||
      (char === "." && (index + 1 === text.length || /\s/.test(text[index + 1] ?? "")));
    if (!isBreak) continue;
    const sentence = text.slice(start, index + 1).trim();
    if (sentence !== "") sentences.push(sentence);
    start = index + 1;
  }
  const tail = text.slice(start).trim();
  if (tail !== "") sentences.push(tail);
  return sentences;
}

function hasCue(normalized: string): boolean {
  return CJK_CUES.some((cue) => normalized.includes(cue)) || EN_CUES.test(normalized);
}

function hasMeaningfulContent(normalized: string): boolean {
  let remainder = normalized.replace(EN_CUES, " ");
  for (const cue of CJK_CUES) remainder = remainder.split(cue).join(" ");
  const characters = remainder.match(/[\p{L}\p{N}]/gu) ?? [];
  return characters.length >= 2;
}

function detectCategory(normalized: string): MemoryCategory {
  if (
    CJK_PREFERENCE_CUES.some((cue) => normalized.includes(cue)) ||
    EN_PREFERENCE_CUES.test(normalized)
  ) {
    return "preference";
  }
  return "convention";
}

function isTaskScoped(normalized: string): boolean {
  return (
    CJK_TASK_MARKERS.some((marker) => normalized.includes(marker)) ||
    EN_TASK_MARKERS.test(normalized)
  );
}

function isQuestionSentence(rawSentence: string): boolean {
  return /[?\uff1f]\s*$/.test(rawSentence.trim());
}

function detectGlobal(normalized: string): boolean {
  return (
    CJK_GLOBAL_MARKERS.some((marker) => normalized.includes(marker)) ||
    EN_GLOBAL_MARKERS.test(normalized)
  );
}

interface DomainRoute {
  readonly kind: "none" | "target" | "invalid";
  readonly domain?: string;
}

function detectDomainRoute(
  normalized: string,
  activeDomains: readonly string[],
  definedDomains: readonly string[],
): DomainRoute {
  const targets: string[] = [];
  const collect = (pattern: RegExp): void => {
    for (const match of normalized.matchAll(pattern)) {
      const target = match[1];
      if (target !== undefined) targets.push(target);
    }
  };
  const routeVerbPattern = new RegExp(
    `(?:${CJK_ROUTE_VERBS.join("|")})\\s*([a-z][a-z0-9-]{0,63})`,
    "g",
  );
  collect(routeVerbPattern);
  collect(/\b(?:shared\s+)?domain\s*:?\s*([a-z][a-z0-9-]{0,63})\b/g);
  collect(/\b([a-z][a-z0-9-]{0,63})\s+domain\b/g);
  for (const name of activeDomains) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const explicit = new RegExp(
      `(?:${CJK_ROUTE_VERBS.join("|")}|\\b(?:in|into|to)\\s+)\\s*${escaped}(?![a-z0-9-])`,
    );
    if (explicit.test(normalized)) targets.push(name);
    const domainMarked = new RegExp(
      `(?:${SHARED_DOMAIN_WORD}|${DOMAIN_WORD}|domain)\\s*:?\\s*${escaped}(?![a-z0-9-])|(?<![a-z0-9-])${escaped}\\s*(?:${SHARED_DOMAIN_WORD}|${DOMAIN_WORD})`,
    );
    if (domainMarked.test(normalized)) targets.push(name);
  }
  if (targets.length === 0) return { kind: "none" };
  for (const target of targets) {
    if (!definedDomains.includes(target) || !activeDomains.includes(target)) {
      return { kind: "invalid" };
    }
  }
  return { kind: "target", domain: targets[0] };
}

export function analyzeUserPrompt(options: AnalyzePromptOptions): CurateProposal | undefined {
  if (options.prompt.trim() === "") return undefined;
  const visible = visiblePromptLines(options.prompt).join("\n");
  if (visible.trim() === "") return undefined;
  for (const rawSentence of splitSentences(visible)) {
    if (hasSecretLikeString(rawSentence)) continue;
    if (isQuestionSentence(rawSentence)) continue;
    const masked = maskSentence(rawSentence);
    const normalized = normalizeForChecks(masked);
    if (normalized.trim() === "") continue;
    if (isTaskScoped(normalized)) continue;
    if (!hasCue(normalized)) continue;
    if (!hasMeaningfulContent(normalized)) continue;

    const route = detectDomainRoute(normalized, options.activeDomains, options.definedDomains);
    if (route.kind === "invalid") continue;
    const scope: "global" | "domain" =
      route.kind === "none" && detectGlobal(normalized) ? "global" : "domain";
    const content = foldToSingleLine(rawSentence);
    if (content === "") continue;
    const descriptionLimit = options.descriptionLimit ?? 200;
    const name = firstSentence(content).slice(0, ENTRY_NAME_LIMIT);
    const description = defaultDescription(content, descriptionLimit);
    if (name === "") continue;
    const proposal: CurateProposal = {
      scope,
      ...(route.kind === "target" && route.domain !== undefined ? { domain: route.domain } : {}),
      category: detectCategory(normalized),
      name,
      description,
      content,
      evidence: content,
    };
    return proposal;
  }
  return undefined;
}

function fieldMatches(left: string, right: string): boolean {
  const a = normalizeForMatch(left);
  const b = normalizeForMatch(right);
  if (a === "" || b === "") return false;
  if (a === b) return true;
  if (a.length < 2 || b.length < 2) return false;
  return a.includes(b) || b.includes(a);
}

/** Entries in the target library that the candidate should update instead of duplicating. */
export function findReplaceableEntries<
  T extends Pick<EntryRecord, "name" | "description" | "body">,
>(entries: readonly T[], proposal: CurateProposal): T[] {
  const candidateFields = [proposal.name, proposal.description, proposal.content];
  return entries.filter((entry) => {
    const entryFields = [entry.name, entry.description ?? "", entry.body];
    for (const candidate of candidateFields) {
      for (const existing of entryFields) {
        if (fieldMatches(candidate, existing)) return true;
      }
    }
    return false;
  });
}

function locationLabel(location: MemoryLocation): string {
  return location === "global"
    ? "global"
    : location === "self"
      ? "domain self"
      : `domain ${location}`;
}

export interface CurationBaseOptions {
  readonly ctx: ExtensionContext;
  readonly config: DualMemConfig;
  readonly sessionDomains?: readonly string[];
  readonly domainStores: DomainStores;
  readonly pendingWrites: PendingWrites;
  readonly changeLog?: ChangeLog;
  readonly onChanged?: (ctx: ExtensionContext) => Promise<void>;
  readonly provenance?: ProvenanceStore;
  readonly quarantine?: QuarantineStore;
}

export interface RunCurationOptions extends CurationBaseOptions {
  readonly prompt: string;
}

export interface RunCurationResult {
  readonly message?: CurateMessage;
}

function performCandidateWrite(
  store: EntryStore,
  location: MemoryLocation,
  proposal: CurateProposal,
  options: CurationBaseOptions,
  source: PendingSource,
): Promise<PendingToolResult> {
  const label = locationLabel(location);
  return (async () => {
    try {
      const result = await store.upsert({
        name: proposal.name,
        description: proposal.description,
        type: proposal.category,
        body: proposal.content,
      });
      if (!result.ok) {
        const text = `Not saved in ${label} (${proposal.category}). ${result.message}`;
        return {
          content: [{ type: "text", text }],
          details: {
            ok: false,
            location,
            category: proposal.category,
            name: proposal.name,
            message: result.message,
          },
          isError: true,
        };
      }
      await options.provenance?.record(
        { dir: store.dir, name: result.value.entry.name },
        "manual",
        source === "model" ? "curate-model" : "curate-heuristic",
      );
      let logNote = "";
      if (result.value.action !== "unchanged" && options.changeLog !== undefined) {
        try {
          await options.changeLog.append({
            ...changeOriginFor(location),
            operation: "upsert",
            oldContent: result.value.previous?.body ?? null,
            newContent: result.value.entry.body,
            oldCategory: result.value.previous?.type ?? null,
            newCategory: result.value.entry.type,
            name: result.value.entry.name,
            oldDescription: result.value.previous?.description ?? null,
            newDescription: result.value.entry.description ?? null,
            storePath: store.dir,
          });
        } catch {
          logNote = " The change log could not be written.";
        }
      }
      const actionWord =
        result.value.action === "unchanged"
          ? "Unchanged"
          : result.value.action === "added"
            ? "Saved"
            : "Updated";
      const message = `${actionWord} in ${label} (${proposal.category}). Index usage ${result.value.indexUsage} / ${store.indexLimit} characters. This change takes effect in a new session or after compaction.${logNote}`;
      await options.onChanged?.(options.ctx).catch(() => {});
      return {
        content: [{ type: "text", text: message }],
        details: {
          ok: true,
          location,
          category: proposal.category,
          name: result.value.entry.name,
          action: result.value.action,
          message,
          content: result.value.entry.body,
          usage: result.value.indexUsage,
        },
      };
    } catch (error) {
      const message = `Unexpected error while saving memory: ${String(error)}`;
      return {
        content: [{ type: "text", text: message }],
        details: {
          ok: false,
          location,
          category: proposal.category,
          name: proposal.name,
          message,
        },
        isError: true,
      };
    }
  })();
}

export async function queueCurateProposal(
  options: CurationBaseOptions,
  proposal: CurateProposal,
  source: PendingSource,
): Promise<RunCurationResult> {
  const { ctx, config } = options;
  const pendingProvenance: PendingProvenance = source === "model" ? "model" : "capture";
  const finding = scanTextForQuarantine(
    [proposal.name, proposal.description, proposal.content, proposal.evidence].join("\n"),
  );
  if (finding !== undefined) {
    const quarantine = options.quarantine ?? new QuarantineStore(config.dataDir);
    const stored = await quarantine.record({ source: pendingProvenance, finding });
    if (stored.ok) {
      ctx.ui.notify(
        `[pi-dual-mem] Curated memory candidate quarantined as ${stored.value.id} (${finding.rule}); not added to pending.`,
        "warning",
      );
    } else {
      ctx.ui.notify(
        `[pi-dual-mem] Curated memory candidate rejected (${finding.rule}); quarantine write failed: ${stored.message}`,
        "warning",
      );
    }
    return {};
  }
  const location: MemoryLocation =
    proposal.scope === "global" ? "global" : (proposal.domain ?? "self");
  const resolved = await options.domainStores.resolve(ctx, location);
  if (!resolved.ok) {
    if (source === "model") {
      ctx.ui.notify(`[pi-dual-mem] Model curation skipped: ${resolved.message}`, "warning");
    }
    return {};
  }
  const store = resolved.value.store;
  const state = await store.read();
  const label = locationLabel(location);

  const replaceable = findReplaceableEntries(state.entries, proposal);
  if (replaceable.length > 0) {
    const names = replaceable.map((entry) => `"${entry.name}"`).join(", ");
    ctx.ui.notify(
      `[pi-dual-mem] Curation skipped: existing ${label} ${replaceable.length === 1 ? "entry" : "entries"} ${names} already cover this. Use dual_mem_upsert to replace it instead of adding a candidate.`,
      "info",
    );
    return {};
  }

  const queuedCandidates = options.pendingWrites.list().filter((item) => item.source !== undefined);
  const pendingDescription = `curate upsert ${label} (${proposal.category}): ${proposal.name}`;
  const duplicateQueued = queuedCandidates.some(
    (item) =>
      normalizeForMatch(item.evidence ?? "") === normalizeForMatch(proposal.evidence) ||
      normalizeForMatch(item.description) === normalizeForMatch(pendingDescription),
  );
  if (duplicateQueued) return {};
  const maxPending = config.curate?.maxPending ?? DEFAULT_CURATE_MAX_PENDING;
  if (queuedCandidates.length >= maxPending) {
    ctx.ui.notify(
      `[pi-dual-mem] Curation queue is full (max ${maxPending}); candidate not queued.`,
      "warning",
    );
    return {};
  }

  const warnings: string[] = [];
  const record: EntryRecord = {
    name: proposal.name,
    description: proposal.description,
    type: proposal.category,
    body: proposal.content,
  };
  const projected = renderEntryIndexBlock(
    [...state.entries, record],
    config.descriptionCharLimit,
  ).length;
  if (projected > store.indexLimit && projected > state.indexUsage) {
    warnings.push(
      `Warning: the index would exceed its ${store.indexLimit}-character budget by ${projected - store.indexLimit} characters (projected ${projected}); shorten the entry before confirming.`,
    );
  }
  if (proposal.content.length > config.entryBodyCharLimit) {
    warnings.push(
      `Warning: the entry body would exceed its ${config.entryBodyCharLimit}-character limit by ${proposal.content.length - config.entryBodyCharLimit} characters; shorten it before confirming.`,
    );
  }

  const pending = options.pendingWrites.add({
    scope: proposal.scope,
    operation: "upsert",
    description: pendingDescription,
    source,
    evidence: proposal.evidence,
    provenance: pendingProvenance,
    proposalOnly: true,
    execute: () => performCandidateWrite(store, location, proposal, options, source),
  });
  const base = `Curated memory candidate ${pending.id} for ${label} (${proposal.category}, ${pendingProvenance}): ${proposal.name}. Proposal only; confirm with /dual-mem confirm ${pending.id} or reject with /dual-mem reject ${pending.id}.`;
  const text = warnings.length > 0 ? `${base} ${warnings.join(" ")}` : base;
  ctx.ui.notify(`[pi-dual-mem] ${text}`, warnings.length > 0 ? "warning" : "info");
  return {
    message: {
      customType: CUSTOM_TYPE,
      content: `[pi-dual-mem] ${text}\nEvidence: ${proposal.evidence}\nContent: ${proposal.content}`,
      display: false,
      details: {
        id: pending.id,
        scope: proposal.scope,
        domain: proposal.domain ?? null,
        location: label,
        category: proposal.category,
        name: proposal.name,
        description: proposal.description,
        content: proposal.content,
        evidence: proposal.evidence,
        source,
        provenance: pendingProvenance,
        proposalOnly: true,
        warnings,
      },
    },
  };
}

export async function runHeuristicCuration(
  options: RunCurationOptions,
): Promise<RunCurationResult> {
  const { config } = options;
  if (!(config.curate?.heuristics ?? DEFAULT_CURATE_HEURISTICS)) return {};
  const activeDomains = resolveActiveDomains(config, options.sessionDomains);
  const definedDomains = Object.keys(config.domainDefinitions);
  const proposal = analyzeUserPrompt({
    prompt: options.prompt,
    activeDomains,
    definedDomains,
    descriptionLimit: config.descriptionCharLimit,
  });
  if (proposal === undefined) return {};
  return queueCurateProposal(options, proposal, "heuristic");
}
