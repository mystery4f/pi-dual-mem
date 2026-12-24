/**
 * Memory locations for tool calls: `profile`, `global`, `self` (the current
 * project's own domain), or the name of an active shared domain. The resolver
 * turns a location into the `EntryStore` that owns its `entries/` directory,
 * using the same DomainLayout the injection path uses, so tools and injection
 * always see the same libraries.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DualMemConfig } from "./config.js";
import { DomainLayout, type DomainLayoutOptions, type DomainLegacyLayout } from "./domain-store.js";
import { PROFILE_DOCUMENT_CHAR_LIMIT } from "./entry-file.js";
import { type EntryStore, EntryStore as EntryStoreClass } from "./entry-store.js";
import { failure, type MemoryResult } from "./store.js";

/**
 * A write target named the way tools name it: `profile`, `global`, `self`, or
 * a shared domain name. `self` is also the default when a tool omits the domain.
 */
export type MemoryLocation = "profile" | "global" | "self" | (string & {});

export interface DomainStoresOptions {
  readonly layout: DomainLayout;
  readonly profileEntriesDir: string;
  readonly globalEntriesDir: string;
  readonly bodyLimit: number;
  readonly descriptionLimit: number;
  readonly indexLimit: number;
}

export interface ResolvedLocation {
  readonly location: MemoryLocation;
  readonly store: EntryStore;
}

export interface DomainLibraryInspection {
  readonly libraries: readonly ResolvedLocation[];
  readonly legacy: DomainLegacyLayout;
}

export interface DomainStoreStack {
  readonly layout: DomainLayout;
  readonly stores: DomainStores;
}

export class DomainStores {
  private layout: DomainLayout;
  private profileDir: string;
  private globalDir: string;
  private bodyLimit: number;
  private descriptionLimit: number;
  private indexLimit: number;
  private globalCache: EntryStore | undefined;
  private profileCache: EntryStore | undefined;

  constructor(options: DomainStoresOptions) {
    this.layout = options.layout;
    this.profileDir = options.profileEntriesDir;
    this.globalDir = options.globalEntriesDir;
    this.bodyLimit = options.bodyLimit;
    this.descriptionLimit = options.descriptionLimit;
    this.indexLimit = options.indexLimit;
  }

  configure(options: DomainStoresOptions): void {
    this.layout = options.layout;
    this.profileDir = options.profileEntriesDir;
    this.globalDir = options.globalEntriesDir;
    this.bodyLimit = options.bodyLimit;
    this.descriptionLimit = options.descriptionLimit;
    this.indexLimit = options.indexLimit;
    this.globalCache = undefined;
    this.profileCache = undefined;
  }

  clear(): void {
    this.globalCache = undefined;
    this.profileCache = undefined;
  }

  /**
   * Resolve a location to its entry store. Unknown shared domains fail with
   * the full declared-domain list so the model can retry with a valid name;
   * the files are never touched on a miss.
   */
  async resolve(
    ctx: ExtensionContext,
    location: MemoryLocation,
  ): Promise<MemoryResult<ResolvedLocation>> {
    return this.resolveWithExtras(ctx, location, []);
  }

  /**
   * Resolve like resolve, additionally accepting shared domain names that are
   * created earlier in the same proposal bundle.
   */
  async resolveWithExtras(
    ctx: ExtensionContext,
    location: MemoryLocation,
    extraActiveNames: readonly string[],
  ): Promise<MemoryResult<ResolvedLocation>> {
    if (location === "profile") {
      return { ok: true, value: { location, store: this.profileStore() } };
    }
    if (location === "global") {
      return { ok: true, value: { location, store: this.globalStore() } };
    }
    const resolved = await this.layout.resolve(ctx.cwd);
    if (location === "self") {
      return { ok: true, value: { location, store: resolved.self } };
    }
    const shared = resolved.shared.find((candidate) => candidate.name === location);
    if (shared !== undefined) {
      return { ok: true, value: { location, store: shared.store } };
    }
    if (extraActiveNames.includes(location)) {
      return { ok: true, value: { location, store: this.layout.sharedStore(location) } };
    }
    return {
      ...failure(
        "E_INVALID",
        `Unknown domain "${location}". Active domains for this project: ${
          resolved.shared.length > 0
            ? resolved.shared.map((entry) => entry.name).join(", ")
            : "(none)"
        }. Omit the domain to write to this project's own domain (self). To activate a shared domain, add its name to the "domains" list in the project's .pi/pi-dual-mem.json, then start a new session or run /dual-mem refresh; dual_mem_list_domains shows defined domains and their activation state.`,
      ),
    };
  }

  /** Every library a read-with-no-scope call should list: profile, global, active shared domains, then self. */
  async resolveAll(ctx: ExtensionContext): Promise<ResolvedLocation[]> {
    const resolved = await this.layout.resolve(ctx.cwd);
    return this.orderedLibraries(resolved.shared, resolved.self);
  }

  /**
   * Read-only library list for one project key in resolveAll order, plus the
   * legacy paths migration would inspect. Never resolves a workspace, locks or
   * migrates legacy files.
   */
  inspectLibraries(projectKey: string): DomainLibraryInspection {
    const resolved = this.layout.librariesFor(projectKey);
    return {
      libraries: this.orderedLibraries(resolved.shared, resolved.self),
      legacy: resolved.legacy,
    };
  }

  private orderedLibraries(
    shared: readonly { readonly name: string; readonly store: EntryStore }[],
    self: EntryStore,
  ): ResolvedLocation[] {
    return [
      { location: "profile", store: this.profileStore() },
      { location: "global", store: this.globalStore() },
      ...shared.map((entry) => ({
        location: entry.name as MemoryLocation,
        store: entry.store,
      })),
      { location: "self", store: self },
    ];
  }

  private profileStore(): EntryStore {
    if (this.profileCache === undefined) {
      this.profileCache = new EntryStoreClass({
        dir: this.profileDir,
        bodyLimit: Math.min(this.bodyLimit, PROFILE_DOCUMENT_CHAR_LIMIT),
        descriptionLimit: this.descriptionLimit,
        indexLimit: this.indexLimit,
      });
    }
    return this.profileCache;
  }

  private globalStore(): EntryStore {
    if (this.globalCache === undefined) {
      this.globalCache = new EntryStoreClass({
        dir: this.globalDir,
        bodyLimit: this.bodyLimit,
        descriptionLimit: this.descriptionLimit,
        indexLimit: this.indexLimit,
      });
    }
    return this.globalCache;
  }
}

/** Layout options derived from one resolved configuration. */
export function domainLayoutOptions(config: DualMemConfig): DomainLayoutOptions {
  return {
    dataDir: config.dataDir,
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
    indexLimit: config.indexCharLimit,
    keyOptions: { projectKey: config.projectKey, aliases: config.projectAliases },
    activeDomains: config.activeDomains,
    definedDomains: config.domainDefinitions,
  };
}

/** Store resolver options derived from one resolved configuration and layout. */
export function domainStoresOptions(
  config: DualMemConfig,
  layout: DomainLayout,
): DomainStoresOptions {
  return {
    layout,
    globalEntriesDir: join(config.dataDir, "global", "entries"),
    profileEntriesDir: join(config.dataDir, "profile", "entries"),
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
    indexLimit: config.indexCharLimit,
  };
}

/** Build one configured layout and store resolver pair for a resolved config. */
export function createDomainStores(config: DualMemConfig): DomainStoreStack {
  const layout = new DomainLayout(domainLayoutOptions(config));
  return { layout, stores: new DomainStores(domainStoresOptions(config, layout)) };
}
