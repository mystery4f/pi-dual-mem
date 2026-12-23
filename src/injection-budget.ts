/**
 * Injection budget for the two memory sections. Once the rendered sections
 * together pass `injectionCharLimit`, shared-domain entries drop oldest-modified
 * first, starting from the last activated domain; global and self entries never
 * drop, so a store that is somehow over budget still shows its newest facts and
 * carries an explicit warning instead of truncating silently.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { SELF_DOMAIN_HEADING } from "./domain-heading.js";
import type { DomainLayout } from "./domain-store.js";
import type { DomainStores } from "./domain-stores.js";
import { DEFAULT_DESCRIPTION_LIMIT, type EntryRecord, indexDetail } from "./entry-file.js";
import { renderEntryIndexBlock } from "./entry-store.js";
import {
  type DomainBlock,
  neutralizeInjectedText,
  renderDomainsSection,
  renderEntryIndexLines,
} from "./injection.js";
import { PROFILE_DOCUMENT_SECTIONS, PROFILE_SUMMARY_LINE_LIMIT } from "./library-descriptions.js";
import { effectiveProvenance, type ProvenanceStore } from "./provenance.js";
import type { InjectionBudgetState, SnapshotContent } from "./snapshot.js";

export interface PendingSections {
  readonly readable: boolean;
  readonly warnings?: readonly string[];
  readonly profile: EntryRecord[];
  readonly profilePath?: string;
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

const SECTION_HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/;
const SUMMARY_LINE = /^\s*(?:[-*]\s+)?summary:\s*(.+)$/i;

interface ProfileSectionSummary {
  readonly heading: string;
  readonly summary: string;
}

function truncateSummary(text: string, limit: number): string {
  const single = text.replace(/\s+/g, " ").trim();
  if (single.length <= limit) return single;
  return `${single.slice(0, Math.max(0, limit - 1)).trimEnd()}\u2026`;
}

/** First sentence of a line, ending at ASCII or CJK terminal punctuation. */
function firstSentence(text: string): string {
  const line = text.replace(/^[-*]\s+/, "").trim();
  const match = /^(.+?[.!?\u3002\uff01\uff1f])(?:\s|$)/u.exec(line);
  return (match?.[1] ?? line).trim();
}

/**
 * Extract up to one summary per document section: the `summary:` line under a
 * heading when present, else the first sentence of the section body.
 */
export function extractProfileSectionSummaries(body: string): ProfileSectionSummary[] {
  const lines = body.split(/\r?\n/);
  const sections: ProfileSectionSummary[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const headingMatch = SECTION_HEADING.exec(lines[index] ?? "");
    if (headingMatch === null) continue;
    const heading = (headingMatch[1] ?? "").trim();
    let summary = "";
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor] ?? "";
      if (SECTION_HEADING.test(line)) break;
      if (line.trim() === "") continue;
      const summaryMatch = SUMMARY_LINE.exec(line);
      summary = summaryMatch === null ? firstSentence(line) : (summaryMatch[1] ?? "").trim();
      break;
    }
    if (heading !== "" && summary !== "") {
      sections.push({ heading, summary });
      if (sections.length >= PROFILE_DOCUMENT_SECTIONS.length) break;
    }
  }
  return sections;
}

/**
 * Render the profile library for injection (ADR-0070): the single persona
 * document shows one summary line per section plus a read hint; entries without
 * section headings fall back to the plain index line.
 */
export function renderProfileSection(
  entries: readonly EntryRecord[],
  descriptionLimit = DEFAULT_DESCRIPTION_LIMIT,
): string {
  if (entries.length === 0) return "";
  const lines: string[] = [];
  let documentName: string | undefined;
  for (const entry of entries) {
    const sections = extractProfileSectionSummaries(entry.body);
    if (sections.length === 0) {
      lines.push(`- ${indexDetail(entry, descriptionLimit)}`);
      continue;
    }
    documentName ??= entry.name;
    for (const section of sections) {
      lines.push(
        `- ${section.heading}: ${truncateSummary(section.summary, PROFILE_SUMMARY_LINE_LIMIT)}`,
      );
    }
  }
  if (documentName !== undefined) {
    lines.push(`full text: dual_mem_read name="${documentName}" scope=profile`);
  }
  return neutralizeInjectedText(lines.join("\n"));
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
          ? renderProfileSection(list, descriptionLimit).length
          : sectionSize(list, dropped[index] ?? 0, descriptionLimit)),
      0,
    );
  while (total() > limit) {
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
  const overLimitBy = Math.max(0, total() - limit);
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
    ...warnings.map((warning) => `> WARNING: memory store unavailable: ${warning}`),
    ...(overLimitBy > 0
      ? [
          `> WARNING: memory injection exceeds the budget by ${overLimitBy} characters; profile, global and self entries are never dropped`,
        ]
      : []),
  ];
  const domains = neutralizeInjectedText(
    [renderedDomains, ...notices].filter((part) => part !== "").join("\n\n"),
  );
  const profile = renderProfileSection(kept[0] ?? [], descriptionLimit);
  const global = renderEntryIndexBlock(kept[1] ?? [], descriptionLimit);
  const budget: InjectionBudgetState = {
    limit,
    used: profile.length + global.length + domains.length,
    hidden,
    overLimitBy,
    unreadable: warnings,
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

export async function collectSections(
  layout: DomainLayout,
  domainStores: DomainStores,
  ctx: ExtensionContext,
  provenance?: ProvenanceStore,
): Promise<PendingSections> {
  const warnings: string[] = [];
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
        profile = provenanceFiltered(
          (await resolved.value.store.read()).entries,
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
        global = provenanceFiltered(
          (await resolved.value.store.read()).entries,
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
      self.push(
        ...provenanceFiltered(
          (await resolved.self.read()).entries,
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
        shared.push({
          name: item.name,
          description: layout.definedDomain(item.name)?.description,
          path: item.store.dir,
          entries: provenanceFiltered(
            (await item.store.read()).entries,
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
  return {
    readable: warnings.length === 0,
    warnings,
    profile,
    ...(profilePath === undefined ? {} : { profilePath }),
    global,
    ...(globalPath === undefined ? {} : { globalPath }),
    self,
    selfPath,
    shared,
  };
}
