/**
 * Unit tests for domain resolution and legacy migration (ADR-0015, ADR-0016).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  convertLegacyMemoryFile,
  DomainLayout,
  listEntryFiles,
  migrateLegacyProject,
} from "../../src/domain-store.js";

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "dual-mem-domains-"));
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

const KEY_OPTIONS = {};
const DEFINED = { "pi-plugin": { name: "pi-plugin", description: "pi plugin work" } };

function layout(active: string[] = ["pi-plugin"]): DomainLayout {
  return new DomainLayout({
    dataDir,
    bodyLimit: 4000,
    descriptionLimit: 200,
    indexLimit: 12000,
    keyOptions: KEY_OPTIONS,
    activeDomains: active,
    definedDomains: DEFINED,
  });
}

describe("DomainLayout", () => {
  it("resolves the self domain under domains/self/<encoded key>/entries", async () => {
    const resolved = await layout().resolve(process.cwd());
    expect(resolved.self.dir).toContain(join("domains", "self"));
    expect(resolved.self.dir.endsWith(join("entries"))).toBe(true);
    expect(resolved.identity.key.length).toBeGreaterThan(0);
    expect(resolved.warnings).toEqual([]);
  });

  it("skips active domains without a definition and warns", async () => {
    const resolved = await layout(["pi-plugin", "unknown-dom"]).resolve(process.cwd());
    expect(resolved.shared.map((shared) => shared.name)).toEqual(["pi-plugin"]);
    expect(resolved.warnings.some((warning) => warning.includes("unknown-dom"))).toBe(true);
  });

  it("returns no shared stores when nothing is active", async () => {
    const resolved = await layout([]).resolve(process.cwd());
    expect(resolved.shared).toEqual([]);
    expect(resolved.warnings).toEqual([]);
  });
});

describe("migrateLegacyProject", () => {
  it("renames a legacy projects/<key> directory into the self domain layout", async () => {
    const legacy = join(dataDir, "projects", "legacy-key");
    await mkdir(join(legacy, "entries"), { recursive: true });
    await writeFile(
      join(legacy, "MEMORY.md"),
      "# Project memory (legacy-key)\n\n- [gotcha] old entry\n",
    );
    const warnings: string[] = [];
    await migrateLegacyProject(legacy, join(dataDir, "domains", "self", "legacy-key"), warnings);
    const migrated = join(dataDir, "domains", "self", "legacy-key");
    expect(await readdir(migrated)).not.toContain("MEMORY.md.bak");
    expect(
      await readFile(
        join(`${dataDir}-bak`, "domains", "self", "legacy-key", "entries", "MEMORY.md.bak"),
        "utf8",
      ),
    ).toContain("old entry");
    expect(await listEntryFiles(join(migrated, "entries"))).toHaveLength(1);
    expect(warnings.some((warning) => warning.includes("Migrated legacy project memory"))).toBe(
      true,
    );
    await expect(() => stat(join(dataDir, "projects", "legacy-key"))).rejects.toThrow();
  });

  it("keeps both directories and warns when legacy still exists next to the new layout", async () => {
    const legacy = join(dataDir, "projects", "legacy-key");
    const selfDir = join(dataDir, "domains", "self", "legacy-key");
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, "MEMORY.md"), "- [gotcha] stale copy\n", "utf8");
    await mkdir(selfDir, { recursive: true });
    const warnings: string[] = [];
    await migrateLegacyProject(legacy, selfDir, warnings);
    expect(await readdir(legacy)).toContain("MEMORY.md");
    expect(await listEntryFiles(join(selfDir, "entries"))).toEqual([]);
    expect(warnings.some((warning) => warning.includes("left untouched"))).toBe(true);
  });
});

describe("convertLegacyMemoryFile", () => {
  it("converts one line-based entry into one entry file and keeps MEMORY.md.bak", async () => {
    const dir = join(dataDir, "conv");
    await mkdir(dir, { recursive: true });
    const memoryPath = join(dir, "MEMORY.md");
    await writeFile(
      memoryPath,
      [
        "# Project memory (conv)",
        "",
        "- [gotcha] CI 只跑一次构建 no tests — 以本地验证为准",
        "- [convention] 分块交付验收",
      ].join("\n"),
      "utf8",
    );
    const warnings: string[] = [];
    await convertLegacyMemoryFile(memoryPath, join(dir, "entries"), warnings);
    const files = await listEntryFiles(join(dir, "entries"));
    expect(files).toHaveLength(2);
    const text = await readFile(join(dir, "entries", files[0] ?? ""), "utf8");
    expect(text).toMatch(/^---\n/);
    expect(text).toContain("type: gotcha");
    expect(text).toContain("no tests — 以本地验证为准");
    expect(await readFile(join(dir, "MEMORY.md.bak"), "utf8")).toContain("分块交付验收");
    await expect(() => readFile(memoryPath, "utf8")).rejects.toThrow();
    expect(warnings.some((warning) => warning.includes("2 line entries"))).toBe(true);
  });

  it("carries v2 sidecar dates into the entry frontmatter", async () => {
    const dir = join(dataDir, "sidecar");
    await mkdir(dir, { recursive: true });
    const memoryPath = join(dir, "MEMORY.md");
    await writeFile(memoryPath, "- [gotcha] keep pnpm\n", "utf8");
    await writeFile(
      `${memoryPath}.dates.json`,
      JSON.stringify({
        "gotcha\u0000keep pnpm": {
          createdAt: "2026-12-13T09:50:43.487Z",
          updatedAt: "2026-12-13T11:05:38.932Z",
        },
      }),
      "utf8",
    );
    const warnings: string[] = [];
    await convertLegacyMemoryFile(memoryPath, join(dir, "entries"), warnings);
    const files = await listEntryFiles(join(dir, "entries"));
    const text = await readFile(join(dir, "entries", files[0] ?? ""), "utf8");
    expect(text).toContain("created: 2026-12-13T09:50:43.487Z");
    expect(text).toContain("modified: 2026-12-13T11:05:38.932Z");
  });

  it("moves the sidecar, dated backups and notes into the backup directory", async () => {
    const dir = join(dataDir, "leftovers");
    const backup = join(dataDir, "leftovers-bak");
    await mkdir(dir, { recursive: true });
    await mkdir(join(dir, "notes"), { recursive: true });
    const memoryPath = join(dir, "MEMORY.md");
    await writeFile(memoryPath, "- [preference] use pnpm\n", "utf8");
    await writeFile(`${memoryPath}.dates.json`, "{}", "utf8");
    await writeFile(`${memoryPath}.bak.20260101T000000`, "- [preference] older\n", "utf8");
    await writeFile(join(dir, "notes", "detail.md"), "detail\n", "utf8");
    const warnings: string[] = [];
    await convertLegacyMemoryFile(
      memoryPath,
      join(dir, "entries"),
      warnings,
      join(backup, "entries"),
    );

    expect(existsSync(`${memoryPath}.dates.json`)).toBe(false);
    expect(existsSync(join(dir, "notes"))).toBe(false);
    expect(existsSync(join(backup, "entries", "MEMORY.md.bak"))).toBe(true);
    expect(existsSync(join(backup, "entries", "MEMORY.md.dates.json"))).toBe(true);
    expect(existsSync(join(backup, "entries", "MEMORY.md.bak.20260101T000000"))).toBe(true);
    expect(existsSync(join(backup, "notes", "detail.md"))).toBe(true);
  });

  it("is idempotent: a second conversion finds no MEMORY.md and leaves entries alone", async () => {
    const dir = join(dataDir, "idem");
    await mkdir(join(dir, "entries"), { recursive: true });
    await writeFile(join(dir, "MEMORY.md"), "- [decision] once\n", "utf8");
    const warnings: string[] = [];
    await convertLegacyMemoryFile(join(dir, "MEMORY.md"), join(dir, "entries"), warnings);
    await expect(
      convertLegacyMemoryFile(join(dir, "MEMORY.md"), join(dir, "entries"), warnings),
    ).rejects.toThrow();
    expect(await listEntryFiles(join(dir, "entries"))).toHaveLength(1);
  });

  it("returns without touching anything when the memory file has no entries", async () => {
    const dir = join(dataDir, "empty");
    await mkdir(dir, { recursive: true });
    const memoryPath = join(dir, "MEMORY.md");
    await writeFile(memoryPath, "# Project memory (empty)\n", "utf8");
    const warnings: string[] = [];
    await convertLegacyMemoryFile(memoryPath, join(dir, "entries"), warnings);
    expect(await readFile(memoryPath, "utf8")).toContain("# Project memory");
    expect(await listEntryFiles(join(dir, "entries"))).toEqual([]);
  });
});
