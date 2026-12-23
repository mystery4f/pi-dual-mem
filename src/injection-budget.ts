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
import { effectiveProvenance, type ProvenanceStore } from "./provenance.js";
import type { InjectionBudgetState, SnapshotContent } from "./snapshot.js";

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
  const profile = renderProfileSection(kept[0] ?? [], descriptionLimit, state.profileDocumentPath);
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
