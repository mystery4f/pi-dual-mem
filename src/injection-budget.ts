/**
 * Injection budget for the two memory sections. Once the rendered sections
 * together pass `injectionCharLimit`, shared-domain entries drop oldest-modified
 * first, starting from the last activated domain; global and self entries never
 * drop, so a store that is somehow over budget still shows its newest facts.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { SELF_DOMAIN_HEADING } from "./domain-heading.js";
import type { DomainLayout } from "./domain-store.js";
import type { DomainStores } from "./domain-stores.js";
import type { EntryRecord } from "./entry-file.js";
import { renderEntryIndexBlock } from "./entry-store.js";
import { type DomainBlock, renderDomainsSection, renderEntryIndexLines } from "./injection.js";
import type { SnapshotContent } from "./snapshot.js";

export interface PendingSections {
  readonly readable: boolean;
  readonly global: EntryRecord[];
  readonly self: EntryRecord[];
  /** Absolute entry directory of the self domain, shown in the injected block. */
  readonly selfPath?: string;
  readonly shared: {
    readonly name: string;
    readonly description?: string;
    readonly entries: EntryRecord[];
  }[];
}

export function droppedMarker(count: number): string {
  return `- (${count} older entries hidden to fit the injection budget)`;
}

function sectionSize(entries: readonly EntryRecord[], dropped: number): number {
  const size = renderEntryIndexBlock(entries).length;
  return dropped === 0 ? size : size + 1 + droppedMarker(dropped).length;
}

export function applyInjectionBudget(state: PendingSections, limit: number): SnapshotContent {
  const kept: EntryRecord[][] = [
    [...state.global],
    [...state.self],
    ...state.shared.map((domain) => [...domain.entries]),
  ];
  const dropped = kept.map(() => 0);
  const total = (): number =>
    kept.reduce((sum, list, index) => sum + sectionSize(list, dropped[index] ?? 0), 0);
  while (total() > limit) {
    let index = kept.length - 1;
    while (index >= 2 && (kept[index]?.length ?? 0) === 0) index -= 1;
    if (index < 2) break;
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
  const selfBlock: DomainBlock = {
    heading: SELF_DOMAIN_HEADING,
    ...(state.selfPath === undefined ? {} : { path: state.selfPath }),
    lines: renderEntryIndexLines(kept[1] ?? []),
  };
  // An empty domain stays in the Active domains index and gets no block, so
  // activating a domain never injects bare headings (scope-v3, empty domains).
  const sharedBlocks: DomainBlock[] = [];
  state.shared.forEach((domain, offset) => {
    const count = dropped[offset + 2] ?? 0;
    const lines = renderEntryIndexLines(kept[offset + 2] ?? []);
    if (count > 0) lines.push(droppedMarker(count));
    if (lines.length === 0) return;
    sharedBlocks.push({
      heading: `### ${domain.name}`,
      lines,
    });
  });
  const domains = state.readable
    ? renderDomainsSection({
        self: selfBlock,
        shared: sharedBlocks,
        selfDescription: "the current repository's own memory",
        sharedDescriptions: state.shared.map((domain) => ({
          name: domain.name,
          description: domain.description,
        })),
      })
    : "";
  return {
    global: renderEntryIndexBlock(kept[0] ?? []),
    domains,
  };
}

export async function collectSections(
  layout: DomainLayout,
  domainStores: DomainStores,
  ctx: ExtensionContext,
): Promise<PendingSections> {
  let global: EntryRecord[] = [];
  try {
    const resolved = await domainStores.resolve(ctx, "global");
    if (resolved.ok) global = (await resolved.value.store.read()).entries;
  } catch {
    // Injection treats an unreadable store as empty; /dual-mem status reports
    // the failure separately instead of breaking every turn.
  }
  const self: EntryRecord[] = [];
  const shared: PendingSections["shared"][number][] = [];
  let readable = true;
  let selfPath: string | undefined;
  try {
    const resolved = await layout.resolve(ctx.cwd);
    selfPath = resolved.self.dir;
    self.push(...(await resolved.self.read()).entries);
    for (const item of resolved.shared) {
      shared.push({
        name: item.name,
        description: layout.definedDomain(item.name)?.description,
        entries: (await item.store.read()).entries,
      });
    }
  } catch {
    readable = false;
  }
  return { readable, global, self, selfPath, shared };
}
