/**
 * Project memory store resolution: one stable directory per project key under
 * `<dataDir>/projects/<encoded key>/MEMORY.md`. The resolver caches by cwd so
 * repeated tool calls do not re-run git.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { join } from "node:path";
import {
  encodeProjectKey,
  type ProjectIdentity,
  type ProjectKeyOptions,
  resolveProjectIdentity,
  resolveProjectKey,
} from "./project-key.js";
import { MemoryStore } from "./store.js";
export interface ResolvedProjectStore {
  readonly identity: ProjectIdentity;
  readonly store: MemoryStore;
  readonly directory: string;
}

export class ProjectStoreResolver {
  private readonly cache = new Map<string, Promise<ResolvedProjectStore>>();
  private dataDir: string;
  private charLimit: number;
  private keyOptions: ProjectKeyOptions;

  constructor(dataDir: string, charLimit: number, keyOptions: ProjectKeyOptions = {}) {
    this.dataDir = dataDir;
    this.charLimit = charLimit;
    this.keyOptions = keyOptions;
  }

  /** Re-point the resolver after settings are resolved or refreshed. */
  configure(dataDir: string, charLimit: number, keyOptions: ProjectKeyOptions = {}): void {
    this.dataDir = dataDir;
    this.charLimit = charLimit;
    this.keyOptions = keyOptions;
    this.cache.clear();
  }

  resolve(cwd: string): Promise<ResolvedProjectStore> {
    const cached = this.cache.get(cwd);
    if (cached) return cached;
    const pending = this.resolveUncached(cwd);
    this.cache.set(cwd, pending);
    return pending;
  }

  clear(): void {
    this.cache.clear();
  }

  private async resolveUncached(cwd: string): Promise<ResolvedProjectStore> {
    const identity = await resolveProjectIdentity(cwd);
    const key = resolveProjectKey(identity.key, this.keyOptions);
    const directory = join(this.dataDir, "projects", encodeProjectKey(key));
    const store = new MemoryStore({
      filePath: join(directory, "MEMORY.md"),
      charLimit: this.charLimit,
    });
    return { identity: { ...identity, key }, store, directory };
  }
}
