import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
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

const exec = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec("git", ["-C", cwd, ...args], { windowsHide: true });
  return stdout;
}

async function initRepo(remotes: Array<[string, string]>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pi-dual-mem-key-"));
  await git(dir, "init", "-q");
  for (const [name, url] of remotes) await git(dir, "remote", "add", name, url);
  return dir;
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
  it("prefers origin over a remote whose name sorts earlier", async () => {
    const repo = await initRepo([
      ["fork", "https://github.com/me/project.git"],
      ["origin", "https://github.com/acme/project.git"],
    ]);
    try {
      const identity = await resolveProjectIdentity(repo);
      expect(identity.key).toBe("github.com/acme/project");
      expect(identity.remoteName).toBe("origin");
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it("prefers the tracked branch's remote when there is no origin", async () => {
    const repo = await initRepo([
      ["alpha", "https://gitlab.com/alpha/project.git"],
      ["zeta", "https://gitlab.com/zeta/project.git"],
    ]);
    try {
      await git(
        repo,
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "init",
      );
      const branch = (await git(repo, "rev-parse", "--abbrev-ref", "HEAD")).trim();
      await git(repo, "update-ref", "refs/remotes/zeta/main", "HEAD");
      await git(repo, "config", `branch.${branch}.remote`, "zeta");
      await git(repo, "config", `branch.${branch}.merge`, "refs/heads/main");
      const identity = await resolveProjectIdentity(repo);
      expect(identity.key).toBe("gitlab.com/zeta/project");
      expect(identity.remoteName).toBe("zeta");
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it("falls back to name order when there is no origin and no tracked remote", async () => {
    const repo = await initRepo([
      ["zeta", "https://gitlab.com/zeta/project.git"],
      ["alpha", "https://gitlab.com/alpha/project.git"],
    ]);
    try {
      const identity = await resolveProjectIdentity(repo);
      expect(identity.key).toBe("gitlab.com/alpha/project");
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});
