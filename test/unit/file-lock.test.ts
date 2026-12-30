/**
 * Atomic rename retry: transient Windows sharing errors retry, other errors
 * fail fast, and persistent sharing errors give up after the attempt limit.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  acquireOwnerLock,
  atomicWrite,
  type OwnerLockHandle,
  reclaimStaleLock,
  renameWithRetry,
  withFileLock,
} from "../../src/file-lock.js";
import { MemoryLockTimeoutError, withLock } from "../../src/store.js";

function fsError(code: string): NodeJS.ErrnoException {
  const error = new Error(code) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

describe("renameWithRetry", () => {
  it("retries transient sharing errors until the rename succeeds", async () => {
    const outcomes: Array<NodeJS.ErrnoException | undefined> = [
      fsError("EPERM"),
      fsError("EACCES"),
      fsError("EBUSY"),
      undefined,
    ];
    const calls: Array<[string, string]> = [];
    await renameWithRetry("from", "to", {
      delayMs: 0,
      rename: async (from, to) => {
        calls.push([from, to]);
        const outcome = outcomes[calls.length - 1];
        if (outcome !== undefined) throw outcome;
      },
    });
    expect(calls).toEqual([
      ["from", "to"],
      ["from", "to"],
      ["from", "to"],
      ["from", "to"],
    ]);
  });

  it("throws non-transient errors immediately", async () => {
    const error = fsError("ENOENT");
    let calls = 0;
    await expect(
      renameWithRetry("from", "to", {
        delayMs: 0,
        rename: async () => {
          calls += 1;
          throw error;
        },
      }),
    ).rejects.toBe(error);
    expect(calls).toBe(1);
  });

  it("gives up after the attempt limit", async () => {
    const error = fsError("EPERM");
    let calls = 0;
    await expect(
      renameWithRetry("from", "to", {
        delayMs: 0,
        rename: async () => {
          calls += 1;
          throw error;
        },
      }),
    ).rejects.toBe(error);
    expect(calls).toBe(10);
  });
});

describe("withFileLock mkdir retries", () => {
  it("retries transient mkdir errors until the lock directory is created", async () => {
    const outcomes: Array<NodeJS.ErrnoException | undefined> = [
      fsError("EPERM"),
      fsError("EACCES"),
      fsError("EBUSY"),
      undefined,
    ];
    const calls: string[] = [];
    const lockPath = join(tmpdir(), `pi-dual-mem-lock-${randomUUID()}`);
    let ran = false;
    await withFileLock(
      lockPath,
      async () => {
        ran = true;
      },
      {
        mkdir: async (path) => {
          calls.push(path);
          const outcome = outcomes[calls.length - 1];
          if (outcome !== undefined) throw outcome;
          await mkdir(path, { recursive: true });
        },
      },
    );
    expect(ran).toBe(true);
    expect(calls).toEqual([lockPath, lockPath, lockPath, lockPath]);
  });

  it("throws non-transient mkdir errors immediately", async () => {
    const error = fsError("ENOENT");
    let calls = 0;
    const lockPath = join(tmpdir(), `pi-dual-mem-lock-${randomUUID()}`);
    await expect(
      withFileLock(lockPath, async () => {}, {
        mkdir: async () => {
          calls += 1;
          throw error;
        },
      }),
    ).rejects.toBe(error);
    expect(calls).toBe(1);
  });

  it("gives up after the mkdir attempt limit", async () => {
    const error = fsError("EPERM");
    let calls = 0;
    const lockPath = join(tmpdir(), `pi-dual-mem-lock-${randomUUID()}`);
    await expect(
      withFileLock(lockPath, async () => {}, {
        mkdir: async () => {
          calls += 1;
          throw error;
        },
      }),
    ).rejects.toBe(error);
    expect(calls).toBe(10);
  });
});

describe("atomicWrite", () => {
  it("keeps the previous file and removes the temporary file when the rename fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-atomic-"));
    try {
      const path = join(root, "target.txt");
      await writeFile(path, "old content", "utf8");
      const failure = new Error("rename failed");
      await expect(
        atomicWrite(path, "new content", {
          rename: async () => {
            throw failure;
          },
        }),
      ).rejects.toBe(failure);
      expect(await readFile(path, "utf8")).toBe("old content");
      expect((await readdir(root)).filter((name) => name.includes(".tmp-"))).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("replaces the target and leaves no temporary file", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-atomic-"));
    try {
      const path = join(root, "target.txt");
      await writeFile(path, "old content", "utf8");
      await atomicWrite(path, "new content");
      expect(await readFile(path, "utf8")).toBe("new content");
      expect((await readdir(root)).filter((name) => name.includes(".tmp-"))).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function tokenAt(path: string): Promise<string> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as { token?: unknown };
  return String(parsed.token);
}

describe("withLock owner token", () => {
  it("keeps the lock while the holder is heartbeating", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "entries.lock");
      let heldToken = "";
      const holder = withLock(
        lockPath,
        async () => {
          heldToken = await tokenAt(lockPath);
          await sleep(2_000);
        },
        { staleMs: 400, waitMs: 2_000, heartbeatMs: 25 },
      );
      await sleep(100);
      await expect(
        withLock(lockPath, async () => {}, { staleMs: 400, waitMs: 1_000, heartbeatMs: 25 }),
      ).rejects.toBeInstanceOf(MemoryLockTimeoutError);
      expect(await tokenAt(lockPath)).toBe(heldToken);
      await holder;
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("takes over a lock left behind by a crashed holder", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "entries.lock");
      await writeFile(lockPath, `${JSON.stringify({ token: "dead", pid: 1 })}\n`, "utf8");
      const past = new Date(Date.now() - 60_000);
      await utimes(lockPath, past, past);
      let ran = false;
      await withLock(
        lockPath,
        async () => {
          ran = true;
        },
        { staleMs: 50, waitMs: 1_000, heartbeatMs: 20 },
      );
      expect(ran).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not delete a lock another holder acquired after the original was removed", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "entries.lock");
      let releaseA: () => void = () => {};
      const gateA = new Promise<void>((resolve) => {
        releaseA = resolve;
      });
      let startedA: () => void = () => {};
      const aStarted = new Promise<void>((resolve) => {
        startedA = resolve;
      });
      const holderA = withLock(
        lockPath,
        async () => {
          startedA();
          await gateA;
        },
        { staleMs: 60_000, waitMs: 1_000, heartbeatMs: 10 },
      );
      await aStarted;
      await rm(lockPath, { force: true });
      let releaseB: () => void = () => {};
      const gateB = new Promise<void>((resolve) => {
        releaseB = resolve;
      });
      let tokenB = "";
      let startedB: () => void = () => {};
      const bStarted = new Promise<void>((resolve) => {
        startedB = resolve;
      });
      const holderB = withLock(
        lockPath,
        async () => {
          tokenB = await tokenAt(lockPath);
          startedB();
          await gateB;
        },
        { staleMs: 60_000, waitMs: 1_000, heartbeatMs: 10 },
      );
      await bStarted;
      releaseA();
      await holderA;
      expect(await tokenAt(lockPath)).toBe(tokenB);
      releaseB();
      await holderB;
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("treats a tokenless legacy lock as another owner's lock", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "entries.lock");
      await writeFile(lockPath, "other-process\n", "utf8");
      await expect(
        withLock(lockPath, async () => "ran", { staleMs: 60_000, waitMs: 80 }),
      ).rejects.toThrow(/Another session is writing/);
      expect(await readFile(lockPath, "utf8")).toBe("other-process\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("withFileLock owner token", () => {
  it("keeps the lock directory while the holder is heartbeating", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "dream.lock");
      let heldToken = "";
      const holder = withFileLock(
        lockPath,
        async () => {
          heldToken = await tokenAt(join(lockPath, "owner.json"));
          await sleep(2_000);
        },
        { staleMs: 400, timeoutMs: 3_000, heartbeatMs: 25, retryMs: 5 },
      );
      await sleep(100);
      await expect(
        withFileLock(lockPath, async () => {}, {
          staleMs: 400,
          timeoutMs: 1_000,
          heartbeatMs: 25,
          retryMs: 5,
        }),
      ).rejects.toThrow("Timed out waiting for file lock");
      expect(await tokenAt(join(lockPath, "owner.json"))).toBe(heldToken);
      await holder;
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("takes over a directory lock left behind by a crashed holder", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "dream.lock");
      await mkdir(lockPath, { recursive: true });
      await writeFile(join(lockPath, "owner.json"), '{"token":"dead"}\n', "utf8");
      const past = new Date(Date.now() - 60_000);
      await utimes(lockPath, past, past);
      let ran = false;
      await withFileLock(
        lockPath,
        async () => {
          ran = true;
        },
        { staleMs: 50, timeoutMs: 1_000, heartbeatMs: 20, retryMs: 5 },
      );
      expect(ran).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not delete a directory lock another holder acquired after the original was removed", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "dream.lock");
      let releaseA: () => void = () => {};
      const gateA = new Promise<void>((resolve) => {
        releaseA = resolve;
      });
      let startedA: () => void = () => {};
      const aStarted = new Promise<void>((resolve) => {
        startedA = resolve;
      });
      const holderA = withFileLock(
        lockPath,
        async () => {
          startedA();
          await gateA;
        },
        { staleMs: 60_000, timeoutMs: 1_000, heartbeatMs: 10, retryMs: 5 },
      );
      await aStarted;
      await rm(lockPath, { recursive: true, force: true });
      let releaseB: () => void = () => {};
      const gateB = new Promise<void>((resolve) => {
        releaseB = resolve;
      });
      let tokenB = "";
      let startedB: () => void = () => {};
      const bStarted = new Promise<void>((resolve) => {
        startedB = resolve;
      });
      const holderB = withFileLock(
        lockPath,
        async () => {
          tokenB = await tokenAt(join(lockPath, "owner.json"));
          startedB();
          await gateB;
        },
        { staleMs: 60_000, timeoutMs: 1_000, heartbeatMs: 10, retryMs: 5 },
      );
      await bStarted;
      releaseA();
      await holderA;
      expect(await tokenAt(join(lockPath, "owner.json"))).toBe(tokenB);
      releaseB();
      await holderB;
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("treats a tokenless legacy owner file as another owner's lock", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "dream.lock");
      await mkdir(lockPath, { recursive: true });
      await writeFile(join(lockPath, "owner.json"), "other-process\n", "utf8");
      await expect(
        withFileLock(lockPath, async () => "ran", { staleMs: 60_000, timeoutMs: 80 }),
      ).rejects.toThrow("Timed out waiting for file lock");
      expect(await readFile(join(lockPath, "owner.json"), "utf8")).toBe("other-process\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("acquireOwnerLock", () => {
  it("takes over a stale lock and writes the caller's payload fields", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "dream.lock");
      await writeFile(
        lockPath,
        JSON.stringify({
          v: 2,
          token: "dead",
          pid: 1,
          hostname: "old-host",
          sessionId: "old-session",
          startedAt: new Date().toISOString(),
        }),
        "utf8",
      );
      const past = new Date(Date.now() - 60_000);
      await utimes(lockPath, past, past);
      const handle = await acquireOwnerLock(lockPath, {
        staleMs: 50,
        heartbeatMs: 10,
        longLived: true,
        payload: (token) =>
          JSON.stringify({
            v: 2,
            token,
            pid: process.pid,
            hostname: "new-host",
            sessionId: "new-session",
            startedAt: new Date().toISOString(),
          }),
      });
      expect(await handle.verify()).toBe(true);
      const parsed = JSON.parse(await readFile(lockPath, "utf8")) as Record<string, unknown>;
      expect(parsed).toMatchObject({
        v: 2,
        pid: process.pid,
        hostname: "new-host",
        sessionId: "new-session",
      });
      expect(parsed.token).not.toBe("dead");
      await handle.release();
      expect(await readdir(root)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("verify turns false after takeover and release keeps the new owner's lock", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "entries.lock");
      const first = await acquireOwnerLock(lockPath, {
        staleMs: 60_000,
        heartbeatMs: 60_000,
      });
      expect(await first.verify()).toBe(true);
      const past = new Date(Date.now() - 120_000);
      await utimes(lockPath, past, past);
      const second = await acquireOwnerLock(lockPath, {
        staleMs: 50,
        heartbeatMs: 60_000,
      });
      const secondToken = await tokenAt(lockPath);
      expect(await second.verify()).toBe(true);
      expect(await first.verify()).toBe(false);
      await first.release();
      expect(await tokenAt(lockPath)).toBe(secondToken);
      expect(await second.verify()).toBe(true);
      await second.release();
      expect(await readdir(root)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("writes default payload fields and releases its own lock once", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "entries.lock");
      const handle = await acquireOwnerLock(lockPath, { staleMs: 60_000, longLived: false });
      const parsed = JSON.parse(await readFile(lockPath, "utf8")) as Record<string, unknown>;
      expect(parsed).toMatchObject({ pid: process.pid });
      expect(typeof parsed.token).toBe("string");
      expect(typeof parsed.createdAt).toBe("string");
      await handle.release();
      await expect(stat(lockPath)).rejects.toMatchObject({ code: "ENOENT" });
      await handle.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("lets only one waiter take over a stale lock and leaves no quarantine file", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "entries.lock");
      await writeFile(lockPath, '{"token":"dead"}\n', "utf8");
      const past = new Date(Date.now() - 60_000);
      await utimes(lockPath, past, past);
      const results = await Promise.allSettled([
        acquireOwnerLock(lockPath, { staleMs: 50, waitMs: 0 }),
        acquireOwnerLock(lockPath, { staleMs: 50, waitMs: 0 }),
      ]);
      const handles = results
        .filter(
          (result): result is PromiseFulfilledResult<OwnerLockHandle> =>
            result.status === "fulfilled",
        )
        .map((result) => result.value);
      expect(handles).toHaveLength(1);
      const winner = handles[0];
      if (winner === undefined) return;
      expect(await winner.verify()).toBe(true);
      expect(await readdir(root)).toEqual(["entries.lock"]);
      await winner.release();
      expect(await readdir(root)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not refresh a short-lived lease", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-owner-"));
    try {
      const lockPath = join(root, "candidate.lock");
      const handle = await acquireOwnerLock(lockPath, { staleMs: 50, longLived: false });
      const old = new Date(Date.now() - 60_000);
      await utimes(lockPath, old, old);
      await sleep(30);
      expect((await stat(lockPath)).mtimeMs).toBeLessThanOrEqual(old.getTime());
      await handle.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("stale lock takeover", () => {
  it("removes a stale file lock and leaves no quarantine file", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-stale-"));
    try {
      const lockPath = join(root, "entries.lock");
      await writeFile(lockPath, '{"token":"dead"}\n', "utf8");
      const past = new Date(Date.now() - 60_000);
      await utimes(lockPath, past, past);
      expect(await reclaimStaleLock(lockPath, "file", 50)).toBe(true);
      expect(await readdir(root)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("restores a fresh file lock that appeared after the stale check", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-stale-"));
    try {
      const lockPath = join(root, "entries.lock");
      await writeFile(lockPath, '{"token":"fresh"}\n', "utf8");
      expect(await reclaimStaleLock(lockPath, "file", 1_000)).toBe(false);
      expect(await readFile(lockPath, "utf8")).toBe('{"token":"fresh"}\n');
      expect(await readdir(root)).toEqual(["entries.lock"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("restores a fresh directory lock that appeared after the stale check", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-stale-"));
    try {
      const lockPath = join(root, "dream.lock");
      await mkdir(lockPath, { recursive: true });
      await writeFile(join(lockPath, "owner.json"), '{"token":"fresh"}\n', "utf8");
      expect(await reclaimStaleLock(lockPath, "directory", 1_000)).toBe(false);
      expect(await readFile(join(lockPath, "owner.json"), "utf8")).toBe('{"token":"fresh"}\n');
      expect(await readdir(root)).toEqual(["dream.lock"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("lets only one of two waiters enter after one stale lock", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-stale-"));
    try {
      const lockPath = join(root, "entries.lock");
      await writeFile(lockPath, '{"token":"dead"}\n', "utf8");
      const past = new Date(Date.now() - 60_000);
      await utimes(lockPath, past, past);
      let active = 0;
      let maxActive = 0;
      const enter = () =>
        withLock(
          lockPath,
          async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await sleep(20);
            active -= 1;
          },
          { staleMs: 50, waitMs: 1_000, heartbeatMs: 10 },
        );
      await Promise.all([enter(), enter()]);
      expect(maxActive).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
