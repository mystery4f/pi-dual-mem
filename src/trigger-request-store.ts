/**
 * Shared lifecycle for project-level trigger request queues: one outstanding
 * request per project stored as a sidecar JSON file, with atomic claim and
 * restore. Each trigger kind supplies its payload rules through an adapter.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { renameWithRetry, withFileLock } from "./file-lock.js";
import { readSidecar, updateSidecar } from "./project-sidecar.js";

/** Per-kind request rules: validation, merge on restore, and sidecar path. */
export interface TriggerRequestAdapter<Request> {
  readonly parse: (value: unknown, projectKey: string) => Request | undefined;
  readonly merge: (current: Request | undefined, incoming: Request) => Request;
  readonly pathFor: (dataDir: string, projectKey: string) => string;
}

/** One coalesced trigger request per project, shared by every trigger kind. */
export class DreamTriggerRequestStore<Request extends { readonly projectKey: string }> {
  private dataDir: string;
  private readonly adapter: TriggerRequestAdapter<Request>;

  constructor(dataDir: string, adapter: TriggerRequestAdapter<Request>) {
    this.dataDir = dataDir;
    this.adapter = adapter;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  pathFor(projectKey: string): string {
    return this.adapter.pathFor(this.dataDir, projectKey);
  }

  async load(projectKey: string): Promise<Request | undefined> {
    return readSidecar(this.pathFor(projectKey), (value) => this.adapter.parse(value, projectKey));
  }

  /** Atomically claim the outstanding request for dispatch. */
  async take(projectKey: string): Promise<Request | undefined> {
    const path = this.pathFor(projectKey);
    await mkdir(dirname(path), { recursive: true });
    return withFileLock(`${path}.lock`, async () => {
      const claimed = `${path}.claimed-${process.pid}-${randomUUID()}`;
      try {
        await renameWithRetry(path, claimed);
      } catch {
        return undefined;
      }
      try {
        return await readSidecar(claimed, (value) => this.adapter.parse(value, projectKey));
      } finally {
        await rm(claimed, { force: true }).catch(() => undefined);
      }
    });
  }

  /** Put a claimed request back, merging it into any request queued since. */
  async restore(request: Request): Promise<Request> {
    const path = this.pathFor(request.projectKey);
    return updateSidecar(
      path,
      (value) => this.adapter.parse(value, request.projectKey),
      (current) => this.adapter.merge(current, request),
    );
  }
}
