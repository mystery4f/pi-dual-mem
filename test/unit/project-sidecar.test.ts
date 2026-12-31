/**
 * Project sidecar storage: damaged-file policy, pretty atomic writes, locked
 * read-modify-write, concurrent updates and caller-supplied family reads.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeProjectKey } from "../../src/project-key.js";
import {
  ProjectSidecarStore,
  readSidecar,
  readSidecarFamily,
  updateSidecar,
  writeSidecar,
} from "../../src/project-sidecar.js";

interface Counter {
  readonly version: 1;
  readonly count: number;
}

function parseCounter(value: unknown): Counter | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    (value as { version?: unknown }).version !== 1 ||
    typeof (value as { count?: unknown }).count !== "number"
  ) {
    return undefined;
  }
  return value as Counter;
}

function increment(current: Counter | undefined): Counter {
  return { version: 1, count: (current?.count ?? 0) + 1 };
}

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-sidecar-"));
  roots.push(root);
  return root;
}

describe("project sidecar", () => {
  it("reads missing, malformed, rejected and throwing sidecars as absent", async () => {
    const root = await makeRoot();
    const path = join(root, "nested", "counter.json");
    expect(await readSidecar(path, parseCounter)).toBeUndefined();

    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{not json", "utf8");
    expect(await readSidecar(path, parseCounter)).toBeUndefined();

    await writeFile(path, JSON.stringify({ version: 2, count: 1 }), "utf8");
    expect(await readSidecar(path, parseCounter)).toBeUndefined();

    await writeFile(path, JSON.stringify({ version: 1, count: 1 }), "utf8");
    expect(
      await readSidecar(path, () => {
        throw new Error("validator refused the file");
      }),
    ).toBeUndefined();
  });

  it("writes pretty JSON through a new parent directory", async () => {
    const root = await makeRoot();
    const path = join(root, "one", "two", "counter.json");
    await writeSidecar(path, { version: 1, count: 2 });
    expect(await readFile(path, "utf8")).toBe('{\n  "version": 1,\n  "count": 2\n}\n');
    expect(await readSidecar(path, parseCounter)).toEqual({ version: 1, count: 2 });
    expect(await readdir(dirname(path))).toEqual(["counter.json"]);
  });

  it("updates a missing sidecar and persists each returned value", async () => {
    const root = await makeRoot();
    const path = join(root, "counter.json");
    const first = await updateSidecar(path, parseCounter, increment);
    expect(first).toEqual({ version: 1, count: 1 });
    const second = await updateSidecar(path, parseCounter, increment);
    expect(second).toEqual({ version: 1, count: 2 });
    expect(await readSidecar(path, parseCounter)).toEqual({ version: 1, count: 2 });
    expect(await readdir(dirname(path))).toEqual(["counter.json"]);
  });

  it("serializes concurrent updates against one lock", async () => {
    const root = await makeRoot();
    const path = join(root, "counter.json");
    await Promise.all(
      Array.from({ length: 12 }, () =>
        updateSidecar(path, parseCounter, async (current) => {
          await new Promise((resolve) => setTimeout(resolve, 2));
          return increment(current);
        }),
      ),
    );
    expect(await readSidecar(path, parseCounter)).toEqual({ version: 1, count: 12 });
    expect(await readdir(dirname(path))).toEqual(["counter.json"]);
  });

  it("releases the lock and keeps the previous file when an update fails", async () => {
    const root = await makeRoot();
    const path = join(root, "counter.json");
    await writeSidecar(path, { version: 1, count: 4 });
    await expect(
      updateSidecar(path, parseCounter, () => {
        throw new Error("updater failed");
      }),
    ).rejects.toThrow("updater failed");
    expect(await readSidecar(path, parseCounter)).toEqual({ version: 1, count: 4 });
    const next = await updateSidecar(path, parseCounter, increment);
    expect(next).toEqual({ version: 1, count: 5 });
  });

  it("reads a caller-supplied host-scoped family and keeps the preferred member", async () => {
    const root = await makeRoot();
    const first = join(root, "one.json");
    const second = join(root, "two.json");
    const broken = join(root, "broken.json");
    await writeSidecar(first, { version: 1, count: 2 });
    await writeSidecar(second, { version: 1, count: 9 });
    await writeFile(broken, "{broken", "utf8");
    expect(
      await readSidecarFamily(
        [first, second, broken],
        parseCounter,
        (candidate, current) => candidate.count > current.count,
      ),
    ).toEqual({ version: 1, count: 9 });
    expect(await readSidecarFamily([], parseCounter, () => true)).toBeUndefined();
  });

  it("lets an update read a wider family before writing only its own path", async () => {
    const root = await makeRoot();
    const local = join(root, "local.json");
    const remote = join(root, "remote.json");
    await writeSidecar(local, { version: 1, count: 1 });
    await writeSidecar(remote, { version: 1, count: 5 });
    const next = await updateSidecar(local, parseCounter, increment, {
      read: () => readSidecar(remote, parseCounter),
    });
    expect(next).toEqual({ version: 1, count: 6 });
    expect(await readSidecar(local, parseCounter)).toEqual({ version: 1, count: 6 });
    expect(await readSidecar(remote, parseCounter)).toEqual({ version: 1, count: 5 });
  });
});

describe("ProjectSidecarStore", () => {
  it("loads, saves and updates one project file under its segment path", async () => {
    const root = await makeRoot();
    const store = new ProjectSidecarStore(root, ["dreams", "state"], parseCounter);
    expect(store.pathFor("project-a")).toBe(
      join(root, "dreams", "state", `${encodeProjectKey("project-a")}.json`),
    );
    expect(await store.load("project-a")).toBeUndefined();

    await store.save("project-a", { version: 1, count: 3 });
    expect(await store.load("project-a")).toEqual({ version: 1, count: 3 });

    const next = await store.update("project-a", increment);
    expect(next).toEqual({ version: 1, count: 4 });
    expect(await store.load("project-a")).toEqual({ version: 1, count: 4 });
    expect(await readdir(join(root, "dreams", "state"))).toEqual([
      `${encodeProjectKey("project-a")}.json`,
    ]);
  });

  it("follows configure and lets a host-scoped store override the file name", async () => {
    const first = await makeRoot();
    const second = await makeRoot();
    const store = new ProjectSidecarStore(first, ["dreams", "activity"], parseCounter);
    await store.save("project-a", { version: 1, count: 1 });
    store.configure(second);
    expect(await store.load("project-a")).toBeUndefined();
    await store.save("project-a", { version: 1, count: 2 });
    expect(await store.load("project-a")).toEqual({ version: 1, count: 2 });

    const hostScoped = new (class extends ProjectSidecarStore<Counter> {
      protected override fileName(encodedProjectKey: string): string {
        return `${encodedProjectKey}.host.json`;
      }
    })(second, ["dreams", "activity"], parseCounter);
    expect(hostScoped.pathFor("project-a")).toBe(
      join(second, "dreams", "activity", `${encodeProjectKey("project-a")}.host.json`),
    );
    await hostScoped.save("project-a", { version: 1, count: 7 });
    expect(await hostScoped.load("project-a")).toEqual({ version: 1, count: 7 });
    expect(await store.load("project-a")).toEqual({ version: 1, count: 2 });
  });

  it("reads a damaged file as absent instead of throwing", async () => {
    const root = await makeRoot();
    const store = new ProjectSidecarStore(root, ["dreams", "state"], parseCounter);
    await mkdir(join(root, "dreams", "state"), { recursive: true });
    await writeFile(store.pathFor("project-a"), "{broken", "utf8");
    expect(await store.load("project-a")).toBeUndefined();
    expect(await store.update("project-a", increment)).toEqual({ version: 1, count: 1 });
  });
});
