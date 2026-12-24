/**
 * Library report loading shared by `/dual-mem status`, `audit` and the memory panel.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { DomainStores, MemoryLocation } from "../domain-stores.js";
import type { EntryRecord } from "../entry-file.js";
import type { EntryStore } from "../entry-store.js";
import { effectiveProvenance, type ProvenanceLevel } from "../provenance.js";
import type { MemoryCommandOptions } from "./memory-options.js";

export interface LibraryReport {
  readonly location: MemoryLocation;
  readonly label: string;
  readonly store: EntryStore;
  readonly entries: readonly EntryRecord[];
  readonly indexUsage: number;
  readonly invalid: number;
  readonly provenance?: Readonly<Record<string, ProvenanceLevel>>;
  readonly error?: string;
}

export async function readLibraryReports(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<LibraryReport[]> {
  let resolved: Awaited<ReturnType<DomainStores["resolveAll"]>>;
  try {
    resolved = await options.domainStores.resolveAll(ctx);
  } catch (error) {
    return [
      {
        location: "global",
        label: "Global memory",
        store: { dir: "" } as EntryStore,
        entries: [],
        indexUsage: 0,
        invalid: 0,
        error: String(error),
      },
    ];
  }
  const config = options.ensureConfig?.();
  const provenance = options.provenance;
  const provenanceState = provenance === undefined ? undefined : await provenance.read();
  const reports: LibraryReport[] = [];
  for (const library of resolved) {
    const label = describeLibrary(
      library.location,
      config?.domainDefinitions[library.location]?.description,
    );
    try {
      const state = await library.store.read();
      const levels: Record<string, ProvenanceLevel> = {};
      if (provenance !== undefined) {
        for (const entry of state.entries) {
          const level = effectiveProvenance(
            provenanceState,
            (dir, name) => provenance.keyFor(dir, name),
            library.store.dir,
            entry.name,
          );
          if (level !== undefined) levels[entry.name] = level;
        }
      }
      reports.push({
        location: library.location,
        label,
        store: library.store,
        entries: state.entries,
        indexUsage: state.indexUsage,
        invalid: state.invalid.length,
        ...(provenance === undefined ? {} : { provenance: levels }),
      });
    } catch (error) {
      reports.push({
        location: library.location,
        label,
        store: library.store,
        entries: [],
        indexUsage: 0,
        invalid: 0,
        error: String(error),
      });
    }
  }
  return reports;
}

export function describeLibrary(location: MemoryLocation, description?: string): string {
  if (location === "profile") return "Profile memory";
  if (location === "global") return "Global memory";
  if (location === "self") return "This project (self domain)";
  return description === undefined || description === ""
    ? `Domain ${location}`
    : `Domain ${location} — ${description}`;
}
