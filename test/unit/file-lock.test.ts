/**
 * Atomic rename retry: transient Windows sharing errors retry, other errors
 * fail fast, and persistent sharing errors give up after the attempt limit.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { atomicWrite, renameWithRetry, withFileLock } from "../../src/file-lock.js";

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
