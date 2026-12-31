/**
 * Dream scan cancellation: an AbortSignal stops an in-flight scan without
 * calling the model, writing a report, or leaving the dream lock held.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CaptureReadPosition, CaptureStore } from "../../src/capture-store.js";
import { resolveConfig } from "../../src/config.js";
import type { DomainStores } from "../../src/domain-stores.js";
import { type DreamProgress, runDream } from "../../src/dream-run.js";
import { PendingWrites } from "../../src/pending.js";
import { memoryDreamCheckpointStore, scriptedDreamExecutor } from "../support/dream-runtime.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

function abortError(): Error {
  const error = new Error("scan aborted");
  error.name = "AbortError";
  return error;
}

class HangingScanCaptureStore extends CaptureStore {
  private resolveStarted: (() => void) | undefined;
  readonly scanStarted: Promise<void>;

  constructor(dataDir: string) {
    super(dataDir);
    this.scanStarted = new Promise<void>((resolve) => {
      this.resolveStarted = resolve;
    });
  }

  override async scanSnapshot(
    projectKey: string,
    signal?: AbortSignal,
    window?: number,
    after?: CaptureReadPosition,
  ) {
    this.resolveStarted?.();
    await new Promise<void>((_resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      signal?.addEventListener("abort", () => reject(abortError()), { once: true });
    });
    return super.scanSnapshot(projectKey, signal, window, after);
  }
}

describe("dream scan cancellation", () => {
  it("cancels a dream when the signal aborts during scan", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-cancel-"));
    roots.push(root);
    const dataDir = join(root, "data");
    const captureStore = new HangingScanCaptureStore(dataDir);
    const controller = new AbortController();
    const progress: DreamProgress[] = [];
    const notices: Array<{ message: string; type: "info" | "warning" }> = [];
    let providerCalls = 0;
    const ctx = {
      cwd: root,
      sessionManager: { getSessionId: () => "cancel-session" },
      ui: { notify: vi.fn() },
    } as unknown as ExtensionContext;
    const domainStores = { resolveAll: async () => [] } as unknown as DomainStores;

    const pending = runDream(
      {
        domainStores,
        captureStore,
        pendingWrites: new PendingWrites(),
        executor: scriptedDreamExecutor(() => {
          providerCalls += 1;
          return "{}";
        }),
        checkpointStore: memoryDreamCheckpointStore(),
      },
      {
        ctx,
        config: resolveConfig({ dataDir }),
        projectKey: "cancel-project",
        projectRoot: root,
        modelLabel: "test/test",
        signal: controller.signal,
        onProgress: (value) => progress.push(value),
        onNotice: (message, type) => notices.push({ message, type }),
      },
    );

    await captureStore.scanStarted;
    controller.abort();
    const report = await pending;

    expect(providerCalls).toBe(0);
    expect(report.ok).toBe(false);
    expect(report.cancelled).toBe(true);
    expect(report.error).toBe("Dream cancelled.");
    expect(report.warnings).toContain("Dream cancelled.");
    expect(progress.at(-1)).toEqual({
      outcome: "skipped",
      error: "Dream cancelled.",
      model: "test/test",
      project: "cancel-project",
    });
    expect(notices).toEqual([{ message: "[pi-dual-mem] Dream cancelled.", type: "info" }]);
    const lock = await captureStore.acquireDreamLock("cancel-project", "other-session");
    expect(lock.ok).toBe(true);
    if (lock.ok) await lock.release();
  });
  it("discards a post-model abort without queuing or writing a report", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-post-model-"));
    roots.push(root);
    const dataDir = join(root, "data");
    const captureStore = new CaptureStore(dataDir);
    await mkdir(captureStore.recordsDir("post-model-project"), { recursive: true });
    await writeFile(
      join(captureStore.recordsDir("post-model-project"), "rec-1.json"),
      JSON.stringify({
        v: 1,
        id: "rec-1",
        projectKey: "post-model-project",
        root,
        cwd: root,
        sessionId: "post-model-session",
        createdAt: "2026-12-20T00:00:00.000Z",
        kind: "user",
        text: "capture for post-model abort",
      }),
      "utf8",
    );
    const controller = new AbortController();
    const progress: DreamProgress[] = [];
    const ctx = {
      cwd: root,
      sessionManager: { getSessionId: () => "post-model-session" },
      ui: { notify: vi.fn() },
    } as unknown as ExtensionContext;
    const domainStores = { resolveAll: async () => [] } as unknown as DomainStores;

    const report = await runDream(
      {
        domainStores,
        captureStore,
        pendingWrites: new PendingWrites(),
        checkpointStore: memoryDreamCheckpointStore(),
        executor: {
          async run() {
            controller.abort();
            return { report: "aborted after model", proposals: [] };
          },
        },
      },
      {
        ctx,
        config: resolveConfig({ dataDir }),
        projectKey: "post-model-project",
        projectRoot: root,
        modelLabel: "test/test",
        signal: controller.signal,
        onProgress: (value) => progress.push(value),
      },
    );

    expect(report.ok).toBe(false);
    expect(report.cancelled).toBe(true);
    expect(report.error).toBe("Dream cancelled.");
    expect(progress.at(-1)).toEqual({
      outcome: "skipped",
      error: "Dream cancelled.",
      model: "test/test",
      project: "post-model-project",
      unreadable: 0,
    });
    await expect(readdir(join(dataDir, "dreams"))).rejects.toMatchObject({ code: "ENOENT" });
    const lock = await captureStore.acquireDreamLock("post-model-project", "other-session");
    expect(lock.ok).toBe(true);
    if (lock.ok) await lock.release();
  });
});
