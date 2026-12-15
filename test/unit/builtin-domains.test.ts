/**
 * Built-in domain detection: the pi-plugin domain activates in a pi package
 * checkout (root `package.json` with a `pi` resource manifest) or inside the
 * pi home (`<home>/.pi`), and nowhere else.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUILT_IN_DOMAINS, detectBuiltInDomains, isPiPackage } from "../../src/builtin-domains.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-dual-mem-builtin-"));
  roots.push(root);
  return root;
}

function writePackage(dir: string, manifest: unknown): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest), "utf8");
}

describe("built-in domains", () => {
  it("ships a non-empty description for pi-plugin", () => {
    const domain = BUILT_IN_DOMAINS.find((candidate) => candidate.name === "pi-plugin");
    expect(domain?.description).toContain("pi extensions");
  });

  it("activates pi-plugin in a repository whose package.json declares pi resources", () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    writePackage(root, { name: "x", pi: { extensions: ["./index.ts"] } });
    expect(detectBuiltInDomains({ cwd: root, agentDir: join(root, "other", "agent") })).toEqual([
      { name: "pi-plugin", reason: "package.json pi manifest" },
    ]);
  });

  it("walks up to the repository root from a subdirectory", () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    writePackage(root, { pi: { skills: ["./skills"] } });
    const nested = join(root, "src", "ui");
    mkdirSync(nested, { recursive: true });
    expect(detectBuiltInDomains({ cwd: nested, agentDir: undefined })).toEqual([
      { name: "pi-plugin", reason: "package.json pi manifest" },
    ]);
  });

  it("reads the repository root manifest, not a nested package.json", () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    writePackage(root, { name: "workspace" });
    writePackage(join(root, "packages", "p"), { pi: { extensions: ["./index.ts"] } });
    expect(isPiPackage(join(root, "packages", "p"))).toBe(false);
  });

  it("falls back to cwd when no .git marks the root", () => {
    const root = tempRoot();
    writePackage(root, { pi: { prompts: ["./prompts"] } });
    expect(isPiPackage(root)).toBe(true);
  });

  it("treats image or changelog fields alone as no pi manifest", () => {
    const root = tempRoot();
    writePackage(root, { name: "x", pi: { image: "preview.png", changelogPath: "CHANGELOG.md" } });
    expect(isPiPackage(root)).toBe(false);
  });

  it("rejects a pi resource field that is not a string array", () => {
    const root = tempRoot();
    writePackage(root, { name: "x", pi: { extensions: "./index.ts" } });
    expect(isPiPackage(root)).toBe(false);
    writePackage(root, { name: "x", pi: { extensions: [1] } });
    expect(isPiPackage(root)).toBe(false);
  });

  it("ignores a malformed package.json", () => {
    const root = tempRoot();
    writeFileSync(join(root, "package.json"), "{ not json", "utf8");
    expect(isPiPackage(root)).toBe(false);
  });

  it("activates inside the pi home even without a package manifest", () => {
    const root = tempRoot();
    const home = join(root, ".pi");
    const agentDir = join(home, "agent");
    const cwd = join(agentDir, "git", "github.com", "x");
    mkdirSync(cwd, { recursive: true });
    expect(detectBuiltInDomains({ cwd, agentDir })).toEqual([
      { name: "pi-plugin", reason: "pi home" },
    ]);
    expect(detectBuiltInDomains({ cwd: home, agentDir })).toEqual([
      { name: "pi-plugin", reason: "pi home" },
    ]);
  });

  it("does not treat another agent directory as the pi home", () => {
    const root = tempRoot();
    const agentDir = join(root, "custom", "agent");
    const cwd = join(root, "custom", "project");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    expect(detectBuiltInDomains({ cwd, agentDir })).toEqual([]);
  });

  it("does not activate when nothing is known about the project", () => {
    expect(detectBuiltInDomains({ cwd: undefined, agentDir: undefined })).toEqual([]);
  });
});
