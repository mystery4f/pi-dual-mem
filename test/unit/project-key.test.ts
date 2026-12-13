import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  encodeProjectKey,
  normalizeRemoteUrl,
  resolveProjectIdentity,
  resolveProjectKey,
} from "../../src/project-key.js";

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
});
