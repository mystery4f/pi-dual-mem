/**
 * The unified debug logger: off by default, module-prefixed records, a
 * defensive sanitizer, best-effort writes and serialized appends.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DebugLogger } from "../../src/debug.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-dual-mem-debug-log-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

const LINE = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z \[pi-dual-mem:[a-z]+\] [a-z_]+ /;

describe("DebugLogger", () => {
  it("writes nothing while disabled", async () => {
    const path = join(root, "logs", "debug.log");
    const logger = new DebugLogger();
    logger.configure({ enabled: false, path });
    logger.log("session", "session_start", { pending: 0 });
    await logger.flush();
    expect(await exists(path)).toBe(false);
  });

  it("writes a module-prefixed line with the snapshot when enabled, creating the parent dir", async () => {
    const path = join(root, "nested", "logs", "debug.log");
    const logger = new DebugLogger({ now: () => new Date("2026-12-20T00:00:00.000Z") });
    logger.configure({ enabled: true, path });
    logger.log("config", "resolved", {
      enabled: true,
      limits: { descriptionCharLimit: 200 },
      libraries: [{ location: "global", entries: 3, indexUsage: 120 }],
    });
    await logger.flush();
    const text = await readFile(path, "utf8");
    expect(text).toMatch(LINE);
    expect(text).toContain("[pi-dual-mem:config] resolved");
    expect(text).toContain('"entries":3');
    expect(text).toContain('"indexUsage":120');
    expect(text).toContain('"descriptionCharLimit":200');
  });

  it("redacts entry bodies, descriptions, secrets and auth headers", async () => {
    const path = join(root, "debug.log");
    const logger = new DebugLogger();
    logger.configure({ enabled: true, path });
    logger.log("capture", "append", {
      body: "SECRET BODY TEXT",
      description: "SECRET DESCRIPTION",
      text: "SECRET PROMPT",
      token: "sk-secret-token",
      apiKey: "secret-api-key",
      authHeaders: "Bearer secret",
      kind: "user",
    });
    await logger.flush();
    const text = await readFile(path, "utf8");
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("sk-secret-token");
    expect(text).not.toContain("secret-api-key");
    expect(text).not.toContain("Bearer secret");
    expect(text).toContain('"body":"[redacted]"');
    expect(text).toContain('"kind":"user"');
  });

  it("swallows a write failure instead of throwing into the caller", async () => {
    const blocker = join(root, "blocker");
    await writeFile(blocker, "not a directory", "utf8");
    const logger = new DebugLogger();
    logger.configure({ enabled: true, path: join(blocker, "debug.log") });
    expect(() => logger.log("tools", "tool_error", { tool: "x" })).not.toThrow();
    await expect(logger.flush()).resolves.toBeUndefined();
  });

  it("keeps concurrent records complete and non-interleaved", async () => {
    const path = join(root, "debug.log");
    const logger = new DebugLogger({ now: () => new Date("2026-12-20T00:00:00.000Z") });
    logger.configure({ enabled: true, path });
    for (let index = 0; index < 50; index += 1) {
      logger.log("session", "status", { index, pending: index });
    }
    await logger.flush();
    const lines = (await readFile(path, "utf8")).split("\n").filter((line) => line !== "");
    expect(lines).toHaveLength(50);
    for (const line of lines) expect(line).toMatch(LINE);
    const indexes = lines.map(
      (line) => (JSON.parse(line.slice(line.indexOf(" {"))) as { index: number }).index,
    );
    expect(indexes).toEqual([...Array.from({ length: 50 }, (_value, index) => index)]);
  });
});
