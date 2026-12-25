/**
 * Built-in domain detection: `pi-plugin` activates in a pi package checkout
 * (root `package.json` with a `pi` resource manifest) or inside the pi home
 * (`<home>/.pi`); `git`, `java` and `typescript` activate on repository and
 * root build/config markers.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUILT_IN_DOMAINS, detectBuiltInDomains, isPiPackage } from "../../src/builtin-domains.js";
import { MEMORY_GUIDANCE } from "../../src/injection.js";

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
function namesAndReasons(context: Parameters<typeof detectBuiltInDomains>[0]) {
  return detectBuiltInDomains(context).map(({ name, reason }) => ({ name, reason }));
}

describe("built-in domains", () => {
  it("derives the guidance examples from the built-in domain list", () => {
    const names = BUILT_IN_DOMAINS.map((domain) => domain.name).join(", ");
    expect(MEMORY_GUIDANCE).toContain(
      `use an existing shared domain such as ${names} when it is active in this project.`,
    );
  });
  it("routes shared subject knowledge by subject, not by the learning repository", () => {
    expect(MEMORY_GUIDANCE).toContain("Route by the fact's subject, never by the repository");
    expect(MEMORY_GUIDANCE).toContain(
      "an extension load or parse failure that stops pi from starting is pi-plugin knowledge even inside a plugin's own checkout",
    );
    expect(MEMORY_GUIDANCE).toContain("true in another repository");
    expect(MEMORY_GUIDANCE).toContain("description in the Active domains index is only a hint");
    expect(MEMORY_GUIDANCE).toContain(
      "never write reusable knowledge into the project's AGENTS.md",
    );
  });
  it("ships a name, detection and English description for every built-in domain", () => {
    expect(BUILT_IN_DOMAINS.map((domain) => domain.name)).toEqual([
      "pi-plugin",
      "git",
      "java",
      "typescript",
    ]);
    for (const domain of BUILT_IN_DOMAINS) {
      expect(domain.description.length).toBeGreaterThan(0);
      expect(domain.description).not.toMatch(/[^\x20-\x7E]/);
    }
  });

  it("returns the built-in description on every detected domain", () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    expect(detectBuiltInDomains({ cwd: root, agentDir: undefined })).toEqual([
      {
        name: "git",
        reason: "git repository",
        description:
          "Git workflows and repository conventions: branching, merging and conflict resolution, commit and PR hygiene, release practices, and dirty-worktree handling.",
      },
    ]);
  });

  it("activates pi-plugin in a repository whose package.json declares pi resources", () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    writePackage(root, { name: "x", pi: { extensions: ["./index.ts"] } });
    expect(namesAndReasons({ cwd: root, agentDir: join(root, "other", "agent") })).toEqual([
      { name: "pi-plugin", reason: "package.json pi manifest" },
      { name: "git", reason: "git repository" },
    ]);
  });

  it("walks up to the repository root from a subdirectory", () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    writePackage(root, { pi: { skills: ["./skills"] } });
    const nested = join(root, "src", "ui");
    mkdirSync(nested, { recursive: true });
    expect(namesAndReasons({ cwd: nested, agentDir: undefined })).toEqual([
      { name: "pi-plugin", reason: "package.json pi manifest" },
      { name: "git", reason: "git repository" },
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
    expect(namesAndReasons({ cwd, agentDir })).toEqual([{ name: "pi-plugin", reason: "pi home" }]);
    expect(namesAndReasons({ cwd: home, agentDir })).toEqual([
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

  it("activates git when a repository root carries .git", () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    const nested = join(root, "src");
    mkdirSync(nested, { recursive: true });
    expect(namesAndReasons({ cwd: nested, agentDir: undefined })).toEqual([
      { name: "git", reason: "git repository" },
    ]);
  });

  it("does not activate git in a plain directory", () => {
    const root = tempRoot();
    expect(detectBuiltInDomains({ cwd: root, agentDir: undefined })).toEqual([]);
  });

  it("activates java on a root Maven or Gradle build file", () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, "pom.xml"), "<project/>", "utf8");
    expect(namesAndReasons({ cwd: join(root, "service"), agentDir: undefined })).toEqual([
      { name: "git", reason: "git repository" },
      { name: "java", reason: "pom.xml" },
    ]);
    for (const file of [
      "build.gradle",
      "build.gradle.kts",
      "settings.gradle",
      "settings.gradle.kts",
    ]) {
      const gradleRoot = tempRoot();
      writeFileSync(join(gradleRoot, file), "", "utf8");
      expect(namesAndReasons({ cwd: gradleRoot, agentDir: undefined })).toEqual([
        { name: "java", reason: file },
      ]);
    }
  });

  it("does not activate java on a nested build file without a root build file", () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    const nested = join(root, "service");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, "pom.xml"), "<project/>", "utf8");
    expect(namesAndReasons({ cwd: nested, agentDir: undefined })).toEqual([
      { name: "git", reason: "git repository" },
    ]);
  });

  it("activates typescript on a root tsconfig.json", () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, "tsconfig.json"), "{}", "utf8");
    expect(namesAndReasons({ cwd: join(root, "src"), agentDir: undefined })).toEqual([
      { name: "git", reason: "git repository" },
      { name: "typescript", reason: "tsconfig.json" },
    ]);
  });

  it("activates typescript when package.json depends on typescript", () => {
    const root = tempRoot();
    writePackage(root, { name: "x", devDependencies: { typescript: "^5.0.0" } });
    expect(namesAndReasons({ cwd: root, agentDir: undefined })).toEqual([
      { name: "typescript", reason: "package.json typescript dependency" },
    ]);
  });

  it("does not activate typescript for a package without typescript", () => {
    const root = tempRoot();
    writePackage(root, { name: "x", dependencies: { react: "^18.0.0" } });
    expect(detectBuiltInDomains({ cwd: root, agentDir: undefined })).toEqual([]);
    writeFileSync(join(root, "package.json"), "{ not json", "utf8");
    expect(detectBuiltInDomains({ cwd: root, agentDir: undefined })).toEqual([]);
  });

  it("ignores a nested tsconfig.json at the repository root", () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    const nested = join(root, "packages", "web");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, "tsconfig.json"), "{}", "utf8");
    expect(namesAndReasons({ cwd: nested, agentDir: undefined })).toEqual([
      { name: "git", reason: "git repository" },
    ]);
  });
});
