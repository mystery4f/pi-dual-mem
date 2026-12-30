import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  encodeProjectKey,
  normalizeRemoteUrl,
  resolveProjectIdentity,
  resolveProjectKey,
} from "../../src/project-key.js";

const execFileAsync = promisify(execFile);

async function initRepo(dir: string, remotes: Record<string, string>): Promise<void> {
  await execFileAsync("git", ["init", "-q", dir], { windowsHide: true });
  for (const [name, url] of Object.entries(remotes)) {
    await execFileAsync("git", ["-C", dir, "remote", "add", name, url], { windowsHide: true });
  }
}

async function commitRepo(repo: string): Promise<void> {
  await writeFile(join(repo, "seed.txt"), "seed\n", "utf8");
  await execFileAsync("git", ["-C", repo, "add", "."], { windowsHide: true });
  await execFileAsync(
    "git",
    [
      "-C",
      repo,
      "-c",
      "user.email=test@example.com",
      "-c",
      "user.name=test",
      "commit",
      "-qm",
      "init",
    ],
    { windowsHide: true },
  );
}

function toSlash(path: string): string {
  return path.replace(/\\/g, "/");
}

describe("normalizeRemoteUrl", () => {
  it("normalizes https, http, ssh, git and scp remotes", () => {
    expect(normalizeRemoteUrl("https://github.com/acme/repo.git")).toBe("github.com/acme/repo");
    expect(normalizeRemoteUrl("http://GitHub.com/acme/repo")).toBe("github.com/acme/repo");
    expect(normalizeRemoteUrl("ssh://git@github.com/acme/repo.git")).toBe("github.com/acme/repo");
    expect(normalizeRemoteUrl("ssh://git@github.com:2222/acme/repo.git")).toBe(
      "github.com:2222/acme/repo",
    );
    expect(normalizeRemoteUrl("git://github.com/acme/repo.git")).toBe("github.com/acme/repo");
    expect(normalizeRemoteUrl("git@github.com:acme/repo.git")).toBe("github.com/acme/repo");
  });

  it("strips credentials and trailing slashes", () => {
    expect(normalizeRemoteUrl("https://user:secret@example.com/acme/repo.git/")).toBe(
      "example.com/acme/repo",
    );
  });

  it("rejects local paths and file URLs", () => {
    expect(normalizeRemoteUrl("/home/me/repo")).toBeUndefined();
    expect(normalizeRemoteUrl("C:\\work\\repo")).toBeUndefined();
    expect(normalizeRemoteUrl("file:///C:/work/repo")).toBeUndefined();
    expect(normalizeRemoteUrl("../repo")).toBeUndefined();
  });
});

describe("encodeProjectKey", () => {
  it("turns separators into double underscores", () => {
    expect(encodeProjectKey("github.com/acme/repo")).toBe("github.com__acme__repo");
    expect(encodeProjectKey("local/C:/work/repo")).toBe("local__C___work__repo");
    expect(encodeProjectKey("local/home/me/repo")).toBe("local__home__me__repo");
  });

  it("cleans Windows reserved characters, trailing dots and spaces", () => {
    expect(encodeProjectKey("local/C:/a<b>c|d?e*f", "win32")).toBe("local__C___a_b_c_d_e_f");
    expect(encodeProjectKey("repo. ", "win32")).toBe("repo");
    expect(encodeProjectKey("CON", "win32")).toBe("_CON");
    expect(encodeProjectKey("lpt1.txt", "win32")).toBe("_lpt1.txt");
    expect(encodeProjectKey("normal", "win32")).toBe("normal");
  });

  it("truncates names over 200 bytes and appends a stable hash", () => {
    const key = `github.com/${"a".repeat(300)}`;
    const encoded = encodeProjectKey(key);
    expect(Buffer.byteLength(encoded, "utf8")).toBeLessThanOrEqual(200);
    expect(encoded).toMatch(/-[0-9a-f]{8}$/);
    expect(encodeProjectKey(key)).toBe(encoded);
  });
});

describe("resolveProjectKey", () => {
  it("lets a manual key override the derived key", () => {
    expect(resolveProjectKey("github.com/acme/repo", { projectKey: "shared" })).toBe("shared");
  });

  it("applies one alias to the derived key", () => {
    expect(
      resolveProjectKey("github.com/acme/old", { aliases: { "github.com/acme/old": "shared" } }),
    ).toBe("shared");
  });

  it("prefers the manual key over an alias for the derived key", () => {
    expect(
      resolveProjectKey("github.com/acme/repo", {
        projectKey: "manual",
        aliases: { "github.com/acme/repo": "shared" },
      }),
    ).toBe("manual");
  });

  it("returns the manual key even when it is also an alias key", () => {
    expect(
      resolveProjectKey("github.com/acme/repo", {
        projectKey: "shared",
        aliases: { shared: "other" },
      }),
    ).toBe("shared");
  });

  it("does not chain aliases", () => {
    expect(
      resolveProjectKey("a", {
        aliases: { a: "b", b: "c" },
      }),
    ).toBe("b");
  });
});

describe("resolveProjectIdentity", () => {
  it("gives a directory outside any repository a local key without a doubled separator", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-dual-mem-key-"));
    try {
      const identity = await resolveProjectIdentity(dir);
      const absolute = (await realpath(dir)).replace(/\\/g, "/").replace(/^\/+/, "");
      expect(identity.source).toBe("local");
      expect(identity.key).toBe(`local/${absolute}`);
      expect(identity.key).not.toContain("//");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("prefers origin over a remote whose name sorts first", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-dual-mem-key-"));
    try {
      await initRepo(dir, {
        fork: "https://github.com/mystery4f/FlClash.git",
        origin: "https://github.com/concord-net/FlClash.git",
      });
      const identity = await resolveProjectIdentity(dir);
      expect(identity.source).toBe("remote");
      expect(identity.remoteName).toBe("origin");
      expect(identity.key).toBe("github.com/concord-net/FlClash");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("falls back to the first remote in name order when origin is absent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-dual-mem-key-"));
    try {
      await initRepo(dir, {
        fork: "https://github.com/mystery4f/FlClash.git",
        upstream: "https://github.com/concord-net/FlClash.git",
      });
      const identity = await resolveProjectIdentity(dir);
      expect(identity.source).toBe("remote");
      expect(identity.remoteName).toBe("fork");
      expect(identity.key).toBe("github.com/mystery4f/FlClash");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("resolveProjectIdentity worktree sharing", () => {
  it("gives a main checkout and its subdirectory one local key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-dual-mem-key-"));
    try {
      const repo = join(dir, "repo");
      await initRepo(repo, {});
      const sub = join(repo, "nested", "deep");
      await mkdir(sub, { recursive: true });
      const rootIdentity = await resolveProjectIdentity(repo);
      const subIdentity = await resolveProjectIdentity(sub);
      const absolute = toSlash(await realpath(repo)).replace(/^\/+/, "");
      expect(rootIdentity.source).toBe("local");
      expect(rootIdentity.key).toBe(`local/${absolute}`);
      expect(subIdentity.key).toBe(rootIdentity.key);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("gives a linked worktree and its subdirectory the main checkout key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-dual-mem-key-"));
    try {
      const repo = join(dir, "repo");
      await initRepo(repo, {});
      await commitRepo(repo);
      const worktree = join(dir, "worktree");
      await execFileAsync("git", ["-C", repo, "worktree", "add", "-q", worktree, "-b", "side"], {
        windowsHide: true,
      });
      const worktreeSub = join(worktree, "nested");
      await mkdir(worktreeSub, { recursive: true });
      const mainIdentity = await resolveProjectIdentity(repo);
      const worktreeIdentity = await resolveProjectIdentity(worktree);
      const worktreeSubIdentity = await resolveProjectIdentity(worktreeSub);
      expect(worktreeIdentity.source).toBe("local");
      expect(worktreeIdentity.key).toBe(mainIdentity.key);
      expect(worktreeSubIdentity.key).toBe(mainIdentity.key);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("resolves a bare repository's worktree to the bare repository's local key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-dual-mem-key-"));
    try {
      const bare = join(dir, "bare.git");
      await execFileAsync("git", ["init", "-q", "--bare", bare], { windowsHide: true });
      const seed = join(dir, "seed");
      await execFileAsync("git", ["clone", "-q", bare, seed], { windowsHide: true });
      await commitRepo(seed);
      await execFileAsync("git", ["-C", seed, "push", "-q", "origin", "HEAD:refs/heads/main"], {
        windowsHide: true,
      });
      const worktree = join(dir, "bare-worktree");
      await execFileAsync("git", ["-C", bare, "worktree", "add", "-q", worktree, "main"], {
        windowsHide: true,
      });
      const worktreeIdentity = await resolveProjectIdentity(worktree);
      const bareIdentity = await resolveProjectIdentity(bare);
      expect(worktreeIdentity.source).toBe("local");
      expect(bareIdentity.source).toBe("local");
      expect(worktreeIdentity.key.startsWith("local/")).toBe(true);
      expect(worktreeIdentity.key).toBe(bareIdentity.key);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps a submodule's own toplevel key instead of its git admin directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-dual-mem-key-"));
    try {
      const superRepo = join(dir, "super");
      await initRepo(superRepo, {});
      await commitRepo(superRepo);
      const subSource = join(dir, "sub-source");
      await initRepo(subSource, {});
      await commitRepo(subSource);
      await execFileAsync(
        "git",
        [
          "-C",
          superRepo,
          "-c",
          "protocol.file.allow=always",
          "submodule",
          "add",
          "-q",
          toSlash(subSource),
          "libs/sub",
        ],
        { windowsHide: true },
      );
      const subDir = join(superRepo, "libs", "sub");
      const identity = await resolveProjectIdentity(subDir);
      const absolute = toSlash(await realpath(subDir)).replace(/^\/+/, "");
      expect(identity.source).toBe("local");
      expect(identity.key).toBe(`local/${absolute}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
