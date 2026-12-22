/**
 * Atomic rename retry: transient Windows sharing errors retry, other errors
 * fail fast, and persistent sharing errors give up after the attempt limit.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { renameWithRetry } from "../../src/file-lock.js";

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
