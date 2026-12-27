/**
 * Injection budget for the two memory sections. Once the rendered sections
 * together pass `injectionCharLimit`, shared-domain entries drop oldest-modified
 * first, starting from the last activated domain; global and self entries never
 * drop, so a store that is somehow over budget still shows its newest facts and
 * carries an explicit warning instead of truncating silently.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join, relative, resolve } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { scanThreatFields } from "./content-safety.js";
import { SELF_DOMAIN_HEADING } from "./domain-heading.js";
import type { DomainLayout } from "./domain-store.js";
import type { DomainStores } from "./domain-stores.js";
import {
  DEFAULT_DESCRIPTION_LIMIT,
  type EntryRecord,
  indexDetail,
  slugForName,
} from "./entry-file.js";
import { retiredReason } from "./entry-lifecycle.js";
import { renderEntryIndexBlock } from "./entry-store.js";
import {
  type DomainBlock,
  estimateTokens,
  type InjectionReport,
  MEMORY_GUIDANCE,
  neutralizeInjectedText,
  renderDomainsSection,
  renderEntryIndexLines,
} from "./injection.js";
import { PROFILE_DOCUMENT_NAME } from "./library-descriptions.js";
import { effectiveProvenance, type ProvenanceStore } from "./provenance.js";
import type { InjectionBudgetState, SnapshotContent } from "./snapshot.js";
import { type UsageEntry, UsageStore, usageKey } from "./usage.js";

export interface PendingSections {
  readonly readable: boolean;
  readonly warnings?: readonly string[];
  readonly profile: EntryRecord[];
  readonly profilePath?: string;
  /** Path of the profile persona document relative to the data directory; shown on the first injected line. */
  readonly profileDocumentPath?: string;
  readonly global: EntryRecord[];
  readonly globalPath?: string;
  readonly self: EntryRecord[];
  /** Absolute entry directory of the self domain, shown in the injected block. */
  readonly selfPath?: string;
  readonly shared: {
    readonly name: string;
    readonly description?: string;
    readonly path?: string;
    readonly entries: EntryRecord[];
  }[];
}

export function droppedMarker(count: number): string {
  return `- (${count} older entries hidden to fit the injection budget)`;
}

function sectionSize(
  entries: readonly EntryRecord[],
  dropped: number,
  descriptionLimit: number,
): number {
  const size = renderEntryIndexBlock(entries, descriptionLimit).length;
  return dropped === 0 ? size : size + 1 + droppedMarker(dropped).length;
}

/**
 * Render the profile library for injection (ADR-0071): the persona document
 * body is injected in full; entries with an empty body fall back to the plain
 * index line.
 */
export function renderProfileSection(
  entries: readonly EntryRecord[],
  descriptionLimit = DEFAULT_DESCRIPTION_LIMIT,
  profileDocumentPath?: string,
): string {
  if (entries.length === 0) return "";
  const blocks: string[] = [];
  for (const entry of entries) {
    const body = entry.body.trim();
    blocks.push(body === "" ? `- ${indexDetail(entry, descriptionLimit)}` : body);
  }
  const content = neutralizeInjectedText(blocks.join("\n\n"));
  if (profileDocumentPath === undefined || profileDocumentPath === "") return content;
  return `path: ${neutralizeInjectedText(profileDocumentPath)}\n\n${content}`;
}

export interface BudgetedInjection {
  readonly content: SnapshotContent;
  readonly kept: readonly (readonly EntryRecord[])[];
}

export function applyInjectionBudgetWithKept(
  state: PendingSections,
  limit: number,
  descriptionLimit = DEFAULT_DESCRIPTION_LIMIT,
): BudgetedInjection {
  const kept: EntryRecord[][] = [
    [...state.profile],
    [...state.global],
    [...state.self],
    ...state.shared.map((domain) => [...domain.entries]),
  ];
  const dropped = kept.map(() => 0);
  const total = (): number =>
    kept.reduce(
      (sum, list, index) =>
        sum +
        (index === 0
          ? renderProfileSection(list, descriptionLimit, state.profileDocumentPath).length
          : sectionSize(list, dropped[index] ?? 0, descriptionLimit)),
      0,
    );
  const contentLimit = Math.max(0, limit - MEMORY_GUIDANCE.length);
  while (total() > contentLimit) {
    let index = kept.length - 1;
    while (index >= 3 && (kept[index]?.length ?? 0) === 0) index -= 1;
    if (index < 3) break;
    const list = kept[index] ?? [];
    let oldest = list[0];
    if (oldest === undefined) break;
    let oldestAt = oldest.modifiedAt ?? "";
    for (const item of list) {
      const at = item.modifiedAt ?? "";
      if (at < oldestAt) {
        oldest = item;
        oldestAt = at;
      }
    }
    const position = list.indexOf(oldest);
    if (position < 0) break;
    list.splice(position, 1);
    dropped[index] = (dropped[index] ?? 0) + 1;
  }
  const hidden = dropped.reduce((sum, count) => sum + count, 0);
  const overLimitBy = Math.max(0, total() - contentLimit);
  const warnings = state.warnings ?? (state.readable ? [] : ["memory stores could not be read"]);
  const selfBlock: DomainBlock = {
    heading: SELF_DOMAIN_HEADING,
    ...(state.selfPath === undefined ? {} : { path: state.selfPath }),
    lines: renderEntryIndexLines(kept[2] ?? [], descriptionLimit),
  };
  // An empty domain stays in the Active domains index and gets no block, so
  // activating a domain never injects bare headings (scope-v3, empty domains).
  const sharedBlocks: DomainBlock[] = [];
  state.shared.forEach((domain, offset) => {
    const count = dropped[offset + 3] ?? 0;
    const lines = renderEntryIndexLines(kept[offset + 3] ?? [], descriptionLimit);
    if (count > 0) lines.push(droppedMarker(count));
    if (lines.length === 0) return;
    sharedBlocks.push({
      heading: `### ${domain.name}`,
      lines,
    });
  });
  const renderedDomains = renderDomainsSection({
    self: selfBlock,
    shared: sharedBlocks,
    selfDescription: "the current repository's own memory",
    sharedDescriptions: state.shared.map((domain) => ({
      name: domain.name,
      description: domain.description,
    })),
  });
  const notices = [
    ...warnings.map((warning) =>
      isStoreWarning(warning)
        ? `> WARNING: memory store unavailable: ${warning}`
        : `> WARNING: ${warning}`,
    ),
    ...(overLimitBy > 0
      ? [
          `> WARNING: memory injection exceeds the budget by ${overLimitBy} characters; profile, global and self entries are never dropped`,
        ]
      : []),
  ];
  const domains = neutralizeInjectedText(
    [renderedDomains, ...notices].filter((part) => part !== "").join("\n\n"),
  );
  const profile = renderProfileSection(kept[0] ?? [], descriptionLimit, state.profileDocumentPath);
  const global = renderEntryIndexBlock(kept[1] ?? [], descriptionLimit);
  const domainsKept = kept.slice(2).reduce((sum, list) => sum + list.length, 0);
  const injectedTotal = MEMORY_GUIDANCE.length + profile.length + global.length + domains.length;
  const report: InjectionReport = {
    guidance: { chars: MEMORY_GUIDANCE.length, entries: 0, truncated: false, dropped: 0 },
    profile: { chars: profile.length, entries: kept[0]?.length ?? 0, truncated: false, dropped: 0 },
    global: { chars: global.length, entries: kept[1]?.length ?? 0, truncated: false, dropped: 0 },
    domains: {
      chars: domains.length,
      entries: domainsKept,
      truncated: hidden > 0,
      dropped: hidden,
    },
    totalChars: injectedTotal,
    capChars: limit,
    overCapBy: Math.max(0, injectedTotal - limit),
    estimatedTokens: estimateTokens(MEMORY_GUIDANCE + profile + global + domains),
  };
  const budget: InjectionBudgetState = {
    limit,
    used: profile.length + global.length + domains.length,
    hidden,
    overLimitBy,
    unreadable: warnings,
    report,
  };
  return { content: { profile, global, domains, budget }, kept };
}

export function applyInjectionBudget(
  state: PendingSections,
  limit: number,
  descriptionLimit = DEFAULT_DESCRIPTION_LIMIT,
): SnapshotContent {
  return applyInjectionBudgetWithKept(state, limit, descriptionLimit).content;
}

function warningText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Store-resolution warnings use a library prefix; other entries are notices. */
function isStoreWarning(warning: string): boolean {
  return (
    warning === "memory stores could not be read" ||
    /^(?:profile|global|self|domains): /.test(warning) ||
    /^domain .+: /.test(warning)
  );
}

function provenanceFiltered(
  entries: readonly EntryRecord[],
  provenance: ProvenanceStore | undefined,
  state: Awaited<ReturnType<ProvenanceStore["read"]>> | undefined,
  entriesDir: string,
): EntryRecord[] {
  if (provenance === undefined) return [...entries];
  return entries.filter(
    (entry) =>
      effectiveProvenance(
        state,
        (dir, name) => provenance.keyFor(dir, name),
        entriesDir,
        entry.name,
      ) === "manual",
  );
}

function safetyFiltered(
  entries: readonly EntryRecord[],
  withheld: { count: number; rules: Set<string> },
): EntryRecord[] {
  return entries.filter((entry) => {
    const findings = scanThreatFields([
      { field: "name", text: entry.name },
      { field: "description", text: entry.description },
      { field: "body", text: entry.body },
    ]);
    if (findings.length === 0) return true;
    withheld.count += 1;
    for (const finding of findings) withheld.rules.add(finding.rule);
    return false;
  });
}

export async function collectSections(
  layout: DomainLayout,
  domainStores: DomainStores,
  ctx: ExtensionContext,
  provenance?: ProvenanceStore,
  modify?: (state: PendingSections) => void,
  now: Date = new Date(),
): Promise<PendingSections> {
  const warnings: string[] = [];
  let retiredCount = 0;
  const dataDir = layout.dataDir;
  let usageEntries: Readonly<Record<string, UsageEntry>> = {};
  let usageAvailable = true;
  try {
    usageEntries = (await new UsageStore(dataDir).read()).entries;
  } catch {
    usageEntries = {};
    usageAvailable = false;
  }
  // Provenance filter first: only entries that would actually be injected can be
  // retired, so a non-injected old entry cannot inflate the retired count or pull
  // a manual entry out through `supersedes`. When usage is unreadable, skip the
  // stale rule (only expired/superseded still apply) to avoid mass false retirement.
  const filterRetired = (entries: EntryRecord[], entriesDir: string | undefined): EntryRecord[] => {
    if (entriesDir === undefined) return entries;
    const candidates = provenanceFiltered(entries, provenance, provenanceState, entriesDir);
    return candidates.filter((entry) => {
      const key = usageKey(dataDir, entriesDir, entry.name);
      const reason = retiredReason(candidates, entry, usageEntries[key], now);
      if (reason === undefined) return true;
      if (reason === "stale" && !usageAvailable) return true;
      retiredCount += 1;
      return false;
    });
  };
  const provenanceState = provenance === undefined ? undefined : await provenance.read();
  let global: EntryRecord[] = [];
  let profile: EntryRecord[] = [];
  let profilePath: string | undefined;
  try {
    const resolved = await domainStores.resolve(ctx, "profile");
    if (!resolved.ok) {
      warnings.push(`profile: ${resolved.message}`);
    } else {
      profilePath = resolved.value.store.dir;
      try {
        const entries = (await resolved.value.store.read()).entries;
        profile = provenanceFiltered(
          filterRetired(entries, profilePath),
          provenance,
          provenanceState,
          profilePath,
        );
      } catch (error) {
        warnings.push(`profile: ${warningText(error)}`);
      }
    }
  } catch (error) {
    warnings.push(`profile: ${warningText(error)}`);
  }
  let globalPath: string | undefined;
  try {
    const resolved = await domainStores.resolve(ctx, "global");
    if (!resolved.ok) {
      warnings.push(`global: ${resolved.message}`);
    } else {
      globalPath = resolved.value.store.dir;
      try {
        const entries = (await resolved.value.store.read()).entries;
        global = provenanceFiltered(
          filterRetired(entries, globalPath),
          provenance,
          provenanceState,
          globalPath,
        );
      } catch (error) {
        warnings.push(`global: ${warningText(error)}`);
      }
    }
  } catch (error) {
    warnings.push(`global: ${warningText(error)}`);
  }
  const self: EntryRecord[] = [];
  const shared: PendingSections["shared"][number][] = [];
  let selfPath: string | undefined;
  try {
    const resolved = await layout.resolve(ctx.cwd);
    selfPath = resolved.self.dir;
    try {
      const entries = (await resolved.self.read()).entries;
      self.push(
        ...provenanceFiltered(
          filterRetired(entries, resolved.self.dir),
          provenance,
          provenanceState,
          resolved.self.dir,
        ),
      );
    } catch (error) {
      warnings.push(`self: ${warningText(error)}`);
    }
    for (const item of resolved.shared) {
      try {
        const entries = (await item.store.read()).entries;
        shared.push({
          name: item.name,
          description: layout.definedDomain(item.name)?.description,
          path: item.store.dir,
          entries: provenanceFiltered(
            filterRetired(entries, item.store.dir),
            provenance,
            provenanceState,
            item.store.dir,
          ),
        });
      } catch (error) {
        warnings.push(`domain ${item.name}: ${warningText(error)}`);
      }
    }
  } catch (error) {
    warnings.push(`domains: ${warningText(error)}`);
  }
  const safetyWithheld = { count: 0, rules: new Set<string>() };
  profile = safetyFiltered(profile, safetyWithheld);
  global = safetyFiltered(global, safetyWithheld);
  self.splice(0, self.length, ...safetyFiltered(self, safetyWithheld));
  for (const domain of shared) {
    domain.entries.splice(
      0,
      domain.entries.length,
      ...safetyFiltered(domain.entries, safetyWithheld),
    );
  }
  const readable = warnings.length === 0;
  if (retiredCount > 0)
    warnings.push(
      `${retiredCount} ${retiredCount === 1 ? "entry" : "entries"} retired from injection`,
    );
  if (safetyWithheld.count > 0) {
    const rules = [...safetyWithheld.rules].sort().join(", ");
    warnings.push(`${safetyWithheld.count} entry(ies) withheld by safety scan: ${rules}`);
  }
  const state: PendingSections = {
    readable,
    warnings,
    profile,
    ...(profilePath === undefined ? {} : { profilePath }),
    global,
    ...(globalPath === undefined ? {} : { globalPath }),
    self,
    selfPath,
    shared,
  };
  modify?.(state);
  return state;
}

/** Path of the profile persona document relative to the data directory (POSIX slashes). */
export function profileDocumentRelativePath(
  profilePath: string | undefined,
  dataDir: string,
): string | undefined {
  if (profilePath === undefined) return undefined;
  const rel = relative(
    resolve(dataDir),
    join(resolve(profilePath), `${slugForName(PROFILE_DOCUMENT_NAME)}.md`),
  );
  return rel.replace(/\\/g, "/");
}

export interface InjectionPreviewOptions {
  readonly dataDir?: string;
  readonly injectionCharLimit: number;
  readonly descriptionCharLimit?: number;
  readonly provenance?: ProvenanceStore;
  readonly modify?: (state: PendingSections) => void;
}

export interface InjectionPreview {
  readonly content: SnapshotContent;
  readonly state: PendingSections;
  readonly kept: readonly (readonly EntryRecord[])[];
}

/** Project an injection with an optional candidate store change (ADR-0108). */
export async function previewInjection(
  layout: DomainLayout,
  domainStores: DomainStores,
  ctx: ExtensionContext,
  options: InjectionPreviewOptions,
): Promise<InjectionPreview> {
  const state = await collectSections(
    layout,
    domainStores,
    ctx,
    options.provenance,
    options.modify,
  );
  const profileDocumentPath = profileDocumentRelativePath(state.profilePath, options.dataDir ?? "");
  const withPath = profileDocumentPath === undefined ? state : { ...state, profileDocumentPath };
  const budgeted = applyInjectionBudgetWithKept(
    withPath,
    options.injectionCharLimit,
    options.descriptionCharLimit,
  );
  return { content: budgeted.content, state: withPath, kept: budgeted.kept };
}
