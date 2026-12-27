/**
 * Nightly dream integration: session_start starts the timer, a due persisted
 * slot runs with the injected durable runtime, and session_shutdown clears the timer.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CaptureStore } from "../../src/capture-store.js";
import { initialNightlyState, NightlyScheduleStore } from "../../src/dream-nightly.js";
import piDualMemExtension from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import { fakeDreamRuntimeOpener } from "../support/dream-runtime.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const roots: string[] = [];
const PROJECT_KEY = "nightly-integration";

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

describe("nightly dream integration", () => {
  it("runs a due slot after session_start and clears failures", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-nightly-int-"));
    roots.push(root);
    const dataDir = join(root, "data");
    const { agentDir } = await seedUserConfig(root, {
      dataDir,
      project: { key: PROJECT_KEY },
      dream: {
        model: { provider: "test", id: "dream-1" },
        nightly: { enabled: true, at: "03:00" },
      },
    });
    const fake = createFakePi();
    const now = new Date(2026, 11, 17, 3, 1, 0, 0);
    let prompts = 0;
    piDualMemExtension(fake.api, {
      agentDir,
      cwd: root,
      now: () => now,
      nightlyPollMs: 10,
      openDreamRuntime: fakeDreamRuntimeOpener(async (prompt) => {
        prompts += 1;
        expect(prompt).toContain("Project: nightly-integration");
        return JSON.stringify({
          report: "Nightly report from the test provider.",
          candidates: [],
        });
      }),
    });
    const ctx = createFakeContext({ cwd: root, sessionId: "nightly-session" });
    const store = new NightlyScheduleStore(dataDir);
    const captureStore = new CaptureStore(dataDir);
    await mkdir(captureStore.recordsDir(PROJECT_KEY), { recursive: true });
    await writeFile(
      join(captureStore.recordsDir(PROJECT_KEY), "seed-nightly.json"),
      JSON.stringify({
        v: 1,
        id: "seed-nightly",
        projectKey: PROJECT_KEY,
        root,
        cwd: root,
        sessionId: "nightly-session",
        createdAt: "2026-12-17T00:00:00.000Z",
        kind: "user",
        text: "nightly seed capture",
      }),
      "utf8",
    );
    await store.save(PROJECT_KEY, {
      ...initialNightlyState(PROJECT_KEY, "03:00", new Date(2026, 11, 16, 3, 0, 0, 0)),
      nextRunAt: new Date(2026, 11, 17, 3, 0, 0, 0).toISOString(),
    });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, ctx);

    const deadline = Date.now() + 3000;
    let state: Awaited<ReturnType<NightlyScheduleStore["load"]>>;
    while (Date.now() < deadline) {
      state = await store.load(PROJECT_KEY);
      if (state?.lastSuccessAt !== undefined) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await fake.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);

    expect(prompts).toBe(1);
    expect(state).toMatchObject({ failureCount: 0, nextRunKind: "nightly" });
    expect(state?.lastSuccessAt).toBe(now.toISOString());
    expect(state?.lastReportPath).toContain("dreams");
  });
});
