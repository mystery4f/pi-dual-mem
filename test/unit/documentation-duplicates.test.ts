import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectDocumentationSources,
  createDocumentationCache,
  findDocumentedDuplicate,
  loadDocumentationFile,
} from "../../src/documentation-duplicates.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-doc-dup-"));
  roots.push(root);
  return root;
}

describe("documentation duplicates with user instruction files", () => {
  it("scans agent AGENTS.md, parent AGENTS.md and the extra context directory, never skills", async () => {
    const root = await tempRoot();
    const agentDir = join(root, ".pi", "agent");
    const projectRoot = join(root, "project");
    await mkdir(join(agentDir, "ctx"), { recursive: true });
    await mkdir(join(agentDir, "skills", "demo"), { recursive: true });
    await mkdir(projectRoot, { recursive: true });
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ extraContext: { dir: "ctx" } }),
    );
    const fact = "Always keep replies short and plain without emojis or filler";
    await writeFile(join(agentDir, "AGENTS.md"), `# Rules\n\n${fact}\n`);
    await writeFile(join(root, ".pi", "AGENTS.md"), `# Parent\n\n${fact}\n`);
    await writeFile(join(agentDir, "ctx", "style.md"), `# Context\n\n${fact}\n`);
    await writeFile(join(agentDir, "skills", "demo", "SKILL.md"), `# Skill\n\n${fact}\n`);

    const sources = await collectDocumentationSources(projectRoot, agentDir);
    const expectedPaths = await Promise.all([
      realpath(join(agentDir, "AGENTS.md")),
      realpath(join(root, ".pi", "AGENTS.md")),
      realpath(join(agentDir, "ctx", "style.md")),
    ]);
    expect(sources.map((source) => source.path)).toEqual(expect.arrayContaining(expectedPaths));
    expect(sources.some((source) => source.path.includes("skills"))).toBe(false);

    const match = await findDocumentedDuplicate(
      projectRoot,
      {
        name: "Reply style",
        description: "Keep replies short and plain",
        content: fact,
      },
      { agentDir },
    );
    expect(match).toBeDefined();
    const realAgentDir = await realpath(agentDir);
    const realParentDir = dirname(realAgentDir);
    expect(match?.path.startsWith(realAgentDir) || match?.path.startsWith(realParentDir)).toBe(
      true,
    );
    expect(match?.line).toBeGreaterThan(0);
  });

  it("skips a missing agent directory silently", async () => {
    const root = await tempRoot();
    const projectRoot = join(root, "project");
    await mkdir(projectRoot, { recursive: true });
    const sources = await collectDocumentationSources(projectRoot, join(root, "missing"));
    expect(sources).toEqual([]);
  });

  it("reuses cached doc snapshots within one run", async () => {
    const root = await tempRoot();
    const projectRoot = join(root, "project");
    await mkdir(join(projectRoot, "docs"), { recursive: true });
    const docPath = join(projectRoot, "docs", "notes.md");
    await writeFile(docPath, "# Notes\n\nCached fact is documented here for duplicate checks\n");
    const cache = createDocumentationCache();
    const sources = await collectDocumentationSources(projectRoot);
    const source = sources.find((item) => item.path === "docs/notes.md");
    expect(source).toBeDefined();
    if (source === undefined) return;
    const [first, second] = await Promise.all([
      loadDocumentationFile(cache, source),
      loadDocumentationFile(cache, source),
    ]);
    expect(first).toBe(second);
    await writeFile(docPath, "# Notes\n\nChanged after cache load\n");
    const again = await loadDocumentationFile(cache, source);
    expect(again?.content).toContain("Cached fact is documented here");
  });
});
