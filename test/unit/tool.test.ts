/**
 * Tool-level contract tests for the v3 domain tools: read, delete, upsert
 * capacity, write policies, and move across global/self/shared domains.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { hostScopedPath } from "../../src/host-file.js";
import piDualMemExtension from "../../src/index.js";
import { PROFILE_DOCUMENT_NAME } from "../../src/library-descriptions.js";
import { encodeProjectKey, resolveProjectIdentity } from "../../src/project-key.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";
import { resolvePendingViaPanel } from "../support/pending-panel.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(settings: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-tool-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...settings });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  return { root, dataDir, fake };
}

/** Write one entry file straight into a domain library (slice-3 tests seed domains directly). */
async function seedEntry(
  dataDir: string,
  domainDir: string,
  name: string,
  type: string,
  body: string,
): Promise<void> {
  const dir =
    domainDir === "global"
      ? join(dataDir, "global", "entries")
      : join(dataDir, "domains", domainDir, "entries");
  await mkdir(dir, { recursive: true });
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "entry";
  await writeFile(
    join(dir, `${slug}.md`),
    `---\nname: ${name}\ntype: ${type}\ncreated: 2026-01-01T00:00:00.000Z\n---\n\n${body}\n`,
    "utf8",
  );
}

/** Activate a shared domain for this project via the project config file. */
async function declareDomain(root: string, name: string): Promise<void> {
  await mkdir(join(root, ".pi"), { recursive: true });
  await writeFile(
    join(root, ".pi", "pi-dual-mem.json"),
    JSON.stringify({ domains: { active: [name] } }),
    "utf8",
  );
}

/** A domain must be defined in the user config for the project activation to take effect. */
function withDomain(name: string, description: string): Record<string, unknown> {
  return { domains: { definitions: { [name]: description }, defaults: [name] } };
}

function textOf(result: { content: Array<{ type: string; text?: string }> } | undefined): string {
  return result?.content.map((item) => item.text ?? "").join("\n") ?? "";
}

describe("dual_mem_read", () => {
  it("reads global and every active domain with paths and usage", async () => {
    const { root, dataDir, fake } = await setup(withDomain("pi-plugin", "Building pi extensions"));
    await declareDomain(root, "pi-plugin");
    await seedEntry(dataDir, "global", "use pnpm", "preference", "use pnpm everywhere");
    await seedEntry(
      dataDir,
      "shared/pi-plugin",
      "prefix names",
      "convention",
      "prefix external names with the plugin name",
    );

    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "read-0",
      {
        category: "architecture",
        name: "uses vitest",
        content: "uses vitest with one config",
        description: "uses vitest with one config",
      },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );

    const read = fake.tools.get("dual_mem_read");
    const result = await read?.execute(
      "read-1",
      {},
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain("Global memory");
    expect(text).toContain("This project (self domain)");
    expect(text).toContain("Domain pi-plugin — Building pi extensions");
    expect(text).toContain("[preference] use pnpm");
    expect(text).toContain("[architecture] uses vitest");
    expect(text).toContain("[convention] prefix names");
    expect(text).toContain("entries");
    expect(text).toMatch(/index [\d,]+ \/ 12,000 characters \(0%\)/);
    const details = result?.details as {
      libraries: Array<{ location: string; entries: unknown[] }>;
    };
    expect(details.libraries.map((library) => library.location)).toEqual([
      "profile",
      "global",
      "pi-plugin",
      "self",
    ]);
    expect(
      details.libraries.find((library) => library.location === "global")?.entries,
    ).toHaveLength(1);
  });

  it("reads only the requested library", async () => {
    const { root, dataDir, fake } = await setup();
    await seedEntry(dataDir, "global", "use pnpm", "preference", "use pnpm everywhere");
    await seedEntry(dataDir, "self/local", "uses vitest", "architecture", "vitest");
    const read = fake.tools.get("dual_mem_read");
    const result = await read?.execute(
      "read-2",
      { scope: "global" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain("Global memory");
    expect(text).not.toContain("This project (self domain)");
  });

  it("finds one entry by exact name across libraries and returns the full body", async () => {
    const { root, dataDir, fake } = await setup(withDomain("pi-plugin", "Building pi extensions"));
    await declareDomain(root, "pi-plugin");
    await seedEntry(
      dataDir,
      "shared/pi-plugin",
      "prefix names",
      "convention",
      "the full body of the entry",
    );
    const read = fake.tools.get("dual_mem_read");
    const result = await read?.execute(
      "read-3",
      { name: "prefix names" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBeFalsy();
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain("Found in pi-plugin");
    expect(text).toContain("the full body of the entry");
  });

  it("finds an entry by a unique description substring", async () => {
    const { root, fake } = await setup();
    const ctx = createFakeContext({ cwd: root });
    await fake.tools.get("dual_mem_upsert")?.execute(
      "read-desc-setup",
      {
        category: "preference",
        name: "use pnpm",
        description: "Use pnpm everywhere",
        content: "Run installs.",
      },
      undefined,
      undefined,
      ctx,
    );
    const result = await fake.tools
      .get("dual_mem_read")
      ?.execute("read-desc", { name: "everywhere" }, undefined, undefined, ctx);
    expect(result?.isError).toBeFalsy();
    expect(textOf(result as { content: Array<{ type: string; text?: string }> })).toContain(
      "Run installs.",
    );
  });

  it("rejects an unknown domain with the active domain list", async () => {
    const { root, fake } = await setup();
    const read = fake.tools.get("dual_mem_read");
    const result = await read?.execute(
      "read-4",
      { scope: "domain", domain: "no-such" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBe(true);
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain('Unknown domain "no-such"');
    expect(text).toContain(".pi/pi-dual-mem.json");
    expect(text).toContain("dual_mem_list_domains");
  });

  it("reports a full index instead of hiding the limit", async () => {
    const { root, dataDir, fake } = await setup({ limits: { index: 10 } });
    await seedEntry(dataDir, "global", "tight", "gotcha", "body");
    const read = fake.tools.get("dual_mem_read");
    const result = await read?.execute(
      "read-full",
      { scope: "global" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toMatch(
      /index [\d,]+ \/ 10 characters \(100%, full; merge or delete entries first; \/dual-mem audit lists candidates\)/,
    );
  });
});

describe("dual_mem_upsert", () => {
  it("writes to the self domain when the domain is omitted and lands in entries/", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    const result = await upsert?.execute(
      "upsert-1",
      {
        category: "architecture",
        name: "uses vitest",
        content: "uses vitest with one config",
        description: "vitest setup",
      },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBeFalsy();
    const entriesDir = join(dataDir, "domains", "self");
    const keys = await readdir(entriesDir);
    const files = await readdir(join(entriesDir, keys[0] ?? "", "entries"));
    expect(files.some((file) => file.endsWith(".md"))).toBe(true);
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain("domain self");
    expect(text).toContain("takes effect in a new session");
    expect(text).toMatch(/Index usage [\d,]+ \/ 12,000 characters \(0%\)/);
  });

  it("writes to a declared shared domain by name", async () => {
    const { root, dataDir, fake } = await setup({
      domains: {
        definitions: { "pi-plugin": "Building pi extensions" },
        defaults: ["pi-plugin"],
      },
    });
    const upsert = fake.tools.get("dual_mem_upsert");
    const result = await upsert?.execute(
      "upsert-2",
      {
        scope: "domain",
        domain: "pi-plugin",
        category: "convention",
        name: "prefix names",
        content: "prefix external names with the plugin name",
      },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBeFalsy();
    const files = await readdir(join(dataDir, "domains", "shared", "pi-plugin", "entries"));
    expect(files.some((file) => file.endsWith(".md"))).toBe(true);
  });

  it("picks up a project domain activated mid-session on the next tool call", async () => {
    const { root, dataDir, fake } = await setup();
    const ctx = createFakeContext({ cwd: root });
    const upsert = fake.tools.get("dual_mem_upsert");
    const first = await upsert?.execute(
      "reload-0",
      {
        scope: "global",
        category: "preference",
        name: "seed",
        content: "seed fact",
      },
      undefined,
      undefined,
      ctx,
    );
    expect(first?.isError).toBeFalsy();

    await declareDomain(root, "git");
    const result = await upsert?.execute(
      "reload-1",
      {
        scope: "domain",
        domain: "git",
        category: "convention",
        name: "commit style",
        content: "Use conventional commits",
      },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBeFalsy();
    const files = await readdir(join(dataDir, "domains", "shared", "git", "entries"));
    expect(files.some((file) => file.endsWith(".md"))).toBe(true);
  });

  it("writes to global with scope global", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const result = await upsert?.execute(
      "upsert-3",
      {
        scope: "global",
        category: "preference",
        name: "use pnpm",
        content: "use pnpm everywhere",
      },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBeFalsy();
    const files = await readdir(join(dataDir, "global", "entries"));
    expect(files.some((file) => file.endsWith(".md"))).toBe(true);
  });

  it("rejects an unknown domain and leaves the disk untouched", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const result = await upsert?.execute(
      "upsert-4",
      {
        scope: "domain",
        domain: "no-such",
        category: "gotcha",
        name: "x",
        content: "y",
      },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBe(true);
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain('Unknown domain "no-such"');
    expect(text).toContain(".pi/pi-dual-mem.json");
    expect(text).toContain("dual_mem_list_domains");
    await expect(readFile(join(dataDir, "domains", "shared"), "utf8")).rejects.toThrow();
  });

  it("rejects a body over the entry limit before touching the file", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const result = await upsert?.execute(
      "capacity-1",
      {
        category: "gotcha",
        name: "too long",
        content: "x".repeat(4001),
      },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBe(true);
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain("4000");
    const selfDir = join(dataDir, "domains", "self");
    const keys = await readdir(selfDir).catch(() => []);
    const entries =
      keys[0] === undefined ? [] : await readdir(join(selfDir, keys[0], "entries")).catch(() => []);
    expect(entries.filter((file) => file.endsWith(".md"))).toHaveLength(0);
  });

  it("replaces an existing entry when the name matches and keeps one file", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    await upsert?.execute(
      "replace-1",
      { category: "architecture", name: "uses vitest", content: "first body" },
      undefined,
      undefined,
      ctx,
    );
    const result = await upsert?.execute(
      "replace-2",
      { category: "architecture", name: "uses vitest", content: "second body" },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBeFalsy();
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain("Updated");
    const selfDir = join(dataDir, "domains", "self");
    const keys = await readdir(selfDir);
    const entriesDir = join(selfDir, keys[0] ?? "", "entries");
    const files = (await readdir(entriesDir)).filter((file) => file.endsWith(".md"));
    expect(files).toHaveLength(1);
    const content = await readFile(join(entriesDir, files[0] ?? ""), "utf8");
    expect(content).toContain("second body");
  });

  it("keeps the existing body when content is omitted on an update", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    await upsert?.execute(
      "partial-1",
      { category: "architecture", name: "uses vitest", content: "original body" },
      undefined,
      undefined,
      ctx,
    );
    const result = await upsert?.execute(
      "partial-2",
      { category: "architecture", name: "uses vitest", description: "updated description" },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBeFalsy();
    expect(result?.details).toMatchObject({
      ok: true,
      action: "replaced",
      description: "updated description",
      content: "original body",
    });
    const selfDir = join(dataDir, "domains", "self");
    const keys = await readdir(selfDir);
    const entriesDir = join(selfDir, keys[0] ?? "", "entries");
    const files = (await readdir(entriesDir)).filter((file) => file.endsWith(".md"));
    expect(files).toHaveLength(1);
    const stored = await readFile(join(entriesDir, files[0] ?? ""), "utf8");
    expect(stored).toContain("original body");
    expect(stored).toContain("description: updated description");
  });

  it("refuses a new entry that omits content and leaves the store untouched", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    const result = await upsert?.execute(
      "partial-missing-1",
      { category: "architecture", name: "brand new entry", description: "description only" },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBe(true);
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain("E_INVALID");
    expect(text).toContain("content is required when creating a new entry");
    const selfDir = join(dataDir, "domains", "self");
    const keys = await readdir(selfDir).catch(() => []);
    const entries =
      keys[0] === undefined ? [] : await readdir(join(selfDir, keys[0], "entries")).catch(() => []);
    expect(entries.filter((file) => file.endsWith(".md"))).toEqual([]);
  });

  it("exposes content as optional in the tool schema", async () => {
    const { fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const required = (upsert?.parameters as { required?: string[] } | undefined)?.required ?? [];
    expect(required).toContain("name");
    expect(required).not.toContain("content");
  });

  it("records a global upsert with scope global and no domain field", async () => {
    const { root, dataDir, fake } = await setup();
    const ctx = createFakeContext({ cwd: root });
    await fake.tools
      .get("dual_mem_upsert")
      ?.execute(
        "log-global-1",
        { scope: "global", category: "preference", name: "global log", content: "global log fact" },
        undefined,
        undefined,
        ctx,
      );
    const records = (await readFile(hostScopedPath(dataDir, "changes", ".jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { scope?: string; domain?: string; operation?: string });
    expect(records.at(-1)).toMatchObject({ scope: "global", operation: "upsert" });
    expect(records.at(-1)?.domain).toBeUndefined();
  });
  it("refuses session logs and dated notes before writing memory", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    for (const params of [
      {
        category: "gotcha",
        name: "Record: gh TLS timeout",
        content: "Retry gh once through the proxy when TLS hangs.",
      },
      {
        category: "decision",
        name: "TLS retry rule",
        content: "2026-12-22 user confirmed: retry gh once through the proxy.",
      },
      {
        category: "gotcha",
        name: "TLS retry rule",
        content: "证据：gh 请求超时后重试一次即可恢复。",
      },
      {
        category: "workflow",
        name: "TLS retry rule",
        description: "This round confirmed the retry behavior",
        content: "Retry gh once through the proxy when TLS hangs.",
      },
      {
        category: "decision",
        name: "TLS retry rule 2026-12-22",
        content: "Retry gh once through the proxy when TLS hangs.",
      },
    ]) {
      const result = await upsert?.execute("admission-1", params, undefined, undefined, ctx);
      expect(result?.isError).toBe(true);
      const text = textOf(result as { content: Array<{ type: string; text?: string }> });
      expect(text).toContain("E_ADMISSION");
      expect(text).toContain("new-session test");
      expect(text).toContain("llm-wiki");
      expect(text).toContain("skip the write");
      expect(text).not.toContain("reason argument");
    }
    const selfDir = join(dataDir, "domains", "self");
    const keys = await readdir(selfDir).catch(() => []);
    const entries =
      keys[0] === undefined ? [] : await readdir(join(selfDir, keys[0], "entries")).catch(() => []);
    expect(entries.filter((file) => file.endsWith(".md"))).toEqual([]);
  });

  it("allows updating an existing entry under a legacy name with clean fields", async () => {
    const { root, dataDir, fake } = await setup();
    await seedEntry(
      dataDir,
      `self/${encodeProjectKey((await resolveProjectIdentity(root)).key)}`,
      "记录 gh TLS 超时重试",
      "workflow",
      "2026-12-20 retry gh through the proxy.",
    );
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    const updated = await upsert?.execute(
      "legacy-update-1",
      {
        category: "workflow",
        name: "记录 gh TLS 超时重试",
        description: "Proxy retry workflow",
        content: "Retry gh through the proxy once when TLS hangs.",
      },
      undefined,
      undefined,
      ctx,
    );
    expect(updated?.isError).toBeFalsy();
    expect(updated?.details).toMatchObject({ ok: true, action: "replaced" });
    const refused = await upsert?.execute(
      "legacy-update-2",
      {
        category: "workflow",
        name: "记录 gh TLS 超时重试",
        description: "Proxy retry workflow",
        content: "2026-12-22 retry gh through the proxy once.",
      },
      undefined,
      undefined,
      ctx,
    );
    expect(refused?.isError).toBe(true);
    expect(textOf(refused as { content: Array<{ type: string; text?: string }> })).toContain(
      "E_ADMISSION",
    );
  });
});

describe("dual_mem_delete", () => {
  it("returns candidates and keeps files unchanged for an ambiguous query", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    await upsert?.execute(
      "delete-setup-1",
      { category: "preference", name: "use pnpm always", content: "use pnpm always" },
      undefined,
      undefined,
      ctx,
    );
    await upsert?.execute(
      "delete-setup-2",
      { category: "convention", name: "use pnpm in CI", content: "use pnpm in CI" },
      undefined,
      undefined,
      ctx,
    );
    const selfDir = join(dataDir, "domains", "self");
    const keys = await readdir(selfDir);
    const entriesDir = join(selfDir, keys[0] ?? "", "entries");
    const before = await readdir(entriesDir);

    const del = fake.tools.get("dual_mem_delete");
    const result = await del?.execute("delete-1", { query: "pnpm" }, undefined, undefined, ctx);
    expect(result?.isError).toBe(true);
    expect(textOf(result as { content: Array<{ type: string; text?: string }> })).toContain(
      "Candidates:",
    );
    const details = result?.details as { candidates?: string[] };
    expect(details.candidates).toHaveLength(2);
    expect(await readdir(entriesDir)).toEqual(before);
  });

  it("deletes one entry by unique substring from the self domain", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    await upsert?.execute(
      "delete-setup-3",
      { category: "preference", name: "use pnpm always", content: "use pnpm always" },
      undefined,
      undefined,
      ctx,
    );
    const del = fake.tools.get("dual_mem_delete");
    const result = await del?.execute("delete-2", { query: "always" }, undefined, undefined, ctx);
    expect(result?.isError).toBeFalsy();
    const selfDir = join(dataDir, "domains", "self");
    const keys = await readdir(selfDir);
    const files = (await readdir(join(selfDir, keys[0] ?? "", "entries"))).filter((file) =>
      file.endsWith(".md"),
    );
    expect(files).toHaveLength(0);
  });

  it("deletes an entry matched only by its description", async () => {
    const { root, dataDir, fake } = await setup();
    const ctx = createFakeContext({ cwd: root });
    await fake.tools.get("dual_mem_upsert")?.execute(
      "delete-desc-setup",
      {
        category: "preference",
        name: "use pnpm",
        description: "Use pnpm everywhere",
        content: "Run installs.",
      },
      undefined,
      undefined,
      ctx,
    );
    const result = await fake.tools
      .get("dual_mem_delete")
      ?.execute("delete-desc", { query: "everywhere" }, undefined, undefined, ctx);
    expect(result?.isError).toBeFalsy();
    const selfDir = join(dataDir, "domains", "self");
    const keys = await readdir(selfDir);
    const files = (await readdir(join(selfDir, keys[0] ?? "", "entries"))).filter((file) =>
      file.endsWith(".md"),
    );
    expect(files).toHaveLength(0);
  });

  it("deletes from global by exact name", async () => {
    const { root, dataDir, fake } = await setup();
    await seedEntry(dataDir, "global", "use pnpm", "preference", "use pnpm everywhere");
    const del = fake.tools.get("dual_mem_delete");
    const result = await del?.execute(
      "delete-3",
      { scope: "global", name: "use pnpm" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBeFalsy();
    const files = (await readdir(join(dataDir, "global", "entries"))).filter((file) =>
      file.endsWith(".md"),
    );
    expect(files).toHaveLength(0);
    const records = (await readFile(hostScopedPath(dataDir, "changes", ".jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { scope?: string; domain?: string; operation?: string });
    expect(records.at(-1)).toMatchObject({ scope: "global", operation: "delete" });
    expect(records.at(-1)?.domain).toBeUndefined();
  });
});

describe("write policies", () => {
  it("defers a domain write until confirmed in the pending panel", async () => {
    const { root, dataDir, fake } = await setup({ writePolicy: { domain: "confirm" } });
    const ctx = createFakeContext({ cwd: root });
    const upsert = fake.tools.get("dual_mem_upsert");
    const result = await upsert?.execute(
      "policy-1",
      { category: "architecture", name: "uses vitest", content: "vitest" },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBeFalsy();
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain("Pending confirmation");
    const details = result?.details as { pendingId?: string };
    expect(details.pendingId).toMatch(/^pending-\d+$/);

    const confirmed = await resolvePendingViaPanel(fake, ctx, "confirm");
    expect(confirmed.message).toContain("Saved");
    const selfDir = join(dataDir, "domains", "self");
    const keys = await readdir(selfDir);
    const files = (await readdir(join(selfDir, keys[0] ?? "", "entries"))).filter((file) =>
      file.endsWith(".md"),
    );
    expect(files).toHaveLength(1);
  });

  it("refuses writes when the policy is off", async () => {
    const { root, fake } = await setup({ writePolicy: { domain: "off" } });
    const upsert = fake.tools.get("dual_mem_upsert");
    const result = await upsert?.execute(
      "policy-2",
      { category: "preference", name: "use pnpm", content: "use pnpm" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBe(true);
    expect(textOf(result as { content: Array<{ type: string; text?: string }> })).toContain(
      "writePolicy=off",
    );
  });
});

describe("dual_mem_move", () => {
  it("moves a self-domain entry to global and appends a move record", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    await upsert?.execute(
      "move-setup-1",
      { category: "architecture", name: "move me", content: "move me" },
      undefined,
      undefined,
      ctx,
    );

    const move = fake.tools.get("dual_mem_move");
    const result = await move?.execute(
      "move-1",
      { from: "self", to: "global", name: "move me" },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBeFalsy();
    expect(textOf(result as { content: Array<{ type: string; text?: string }> })).toContain(
      "Moved",
    );
    const globalFiles = (await readdir(join(dataDir, "global", "entries"))).filter((file) =>
      file.endsWith(".md"),
    );
    expect(globalFiles).toHaveLength(1);
    const log = await readFile(hostScopedPath(dataDir, "changes", ".jsonl"), "utf8");
    expect(log).toContain('"operation":"move"');
    expect(log).toContain('"targetScope":"global"');
  });

  it("moves a shared-domain entry to the self domain", async () => {
    const { root, dataDir, fake } = await setup({
      domains: {
        definitions: { "pi-plugin": "Building pi extensions" },
        defaults: ["pi-plugin"],
      },
    });
    await seedEntry(
      dataDir,
      "shared/pi-plugin",
      "prefix names",
      "convention",
      "prefix external names",
    );
    const move = fake.tools.get("dual_mem_move");
    const result = await move?.execute(
      "move-2",
      { from: "pi-plugin", to: "self", name: "prefix names" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBeFalsy();
    const selfDir = join(dataDir, "domains", "self");
    const keys = await readdir(selfDir);
    const moved = (await readdir(join(selfDir, keys[0] ?? "", "entries"))).filter((file) =>
      file.endsWith(".md"),
    );
    expect(moved).toHaveLength(1);
    const shared = (
      await readdir(join(dataDir, "domains", "shared", "pi-plugin", "entries"))
    ).filter((file) => file.endsWith(".md"));
    expect(shared).toHaveLength(0);
  });

  it("moves an entry matched only by its description", async () => {
    const { root, dataDir, fake } = await setup();
    const ctx = createFakeContext({ cwd: root });
    await fake.tools.get("dual_mem_upsert")?.execute(
      "move-desc-setup",
      {
        category: "preference",
        name: "use pnpm",
        description: "Use pnpm everywhere",
        content: "Run installs.",
      },
      undefined,
      undefined,
      ctx,
    );
    const result = await fake.tools
      .get("dual_mem_move")
      ?.execute(
        "move-desc",
        { from: "self", to: "global", query: "everywhere" },
        undefined,
        undefined,
        ctx,
      );
    expect(result?.isError).toBeFalsy();
    expect(textOf(result as { content: Array<{ type: string; text?: string }> })).toContain(
      "Moved",
    );
    const globalFiles = (await readdir(join(dataDir, "global", "entries"))).filter((file) =>
      file.endsWith(".md"),
    );
    expect(globalFiles).toHaveLength(1);
  });

  it("rejects a move between the same library", async () => {
    const { root, fake } = await setup();
    const move = fake.tools.get("dual_mem_move");
    const result = await move?.execute(
      "move-3",
      { from: "self", to: "self", name: "x" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBe(true);
    expect(textOf(result as { content: Array<{ type: string; text?: string }> })).toContain(
      "must differ",
    );
  });

  it("refuses to save facts already documented in repository docs", async () => {
    const { root, dataDir, fake } = await setup();
    await mkdir(join(root, "docs"), { recursive: true });
    const documentedFact =
      "The pending review panel uses one accent color and never color-codes scopes or actions.";
    await writeFile(join(root, "docs", "adr-doc.md"), `# ADR\n\n${documentedFact}\n`, "utf8");
    const upsert = fake.tools.get("dual_mem_upsert");
    const refused = await upsert?.execute(
      "doc-1",
      {
        category: "convention",
        name: "Pending review panel uses one accent color",
        description: "Pending review panel color constraint",
        content: documentedFact,
      },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(refused?.isError).toBe(true);
    const refusedText = textOf(refused as { content: Array<{ type: string; text?: string }> });
    expect(refusedText).toContain("duplicates repository docs at docs/adr-doc.md:");
    expect(refusedText).toContain("LLM wiki");
    expect(await readdir(join(dataDir, "global", "entries")).catch(() => [])).toEqual([]);
    expect(await readdir(join(dataDir, "domains", "self")).catch(() => [])).toEqual([]);

    const allowed = await upsert?.execute(
      "doc-2",
      {
        category: "workflow",
        name: "Run the full test suite",
        description: "Test gate before committing",
        content: "Always run the full test suite before committing changes.",
      },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(allowed?.isError).not.toBe(true);
  });
});

describe("profile library", () => {
  it("supports upsert, read, list and delete in the profile library", async () => {
    const { root, dataDir, fake } = await setup({ writePolicy: { profile: "auto" } });
    const ctx = createFakeContext({ cwd: root });
    const upsert = fake.tools.get("dual_mem_upsert");
    const created = await upsert?.execute(
      "profile-1",
      {
        scope: "profile",
        category: "preference",
        name: PROFILE_DOCUMENT_NAME,
        content: "The user prefers short replies.",
      },
      undefined,
      undefined,
      ctx,
    );
    expect(created?.isError).not.toBe(true);
    const files = (await readdir(join(dataDir, "profile", "entries"))).filter((file) =>
      file.endsWith(".md"),
    );
    expect(files).toHaveLength(1);

    const read = fake.tools.get("dual_mem_read");
    const readResult = await read?.execute(
      "profile-2",
      { scope: "profile" },
      undefined,
      undefined,
      ctx,
    );
    const readText = textOf(readResult as { content: Array<{ type: string; text?: string }> });
    expect(readText).toContain("Profile memory");
    expect(readText).toContain(`[preference] ${PROFILE_DOCUMENT_NAME}`);

    const list = fake.tools.get("dual_mem_list_memories");
    const listResult = await list?.execute(
      "profile-3",
      { scope: "profile" },
      undefined,
      undefined,
      ctx,
    );
    const listText = textOf(listResult as { content: Array<{ type: string; text?: string }> });
    expect(listText).toContain("## profile");
    expect(listText).toContain(PROFILE_DOCUMENT_NAME);

    const remove = fake.tools.get("dual_mem_delete");
    const removed = await remove?.execute(
      "profile-4",
      { scope: "profile", name: PROFILE_DOCUMENT_NAME },
      undefined,
      undefined,
      ctx,
    );
    expect(removed?.isError).not.toBe(true);
    expect(
      (await readdir(join(dataDir, "profile", "entries"))).filter((file) => file.endsWith(".md")),
    ).toHaveLength(0);
    const records = (await readFile(hostScopedPath(dataDir, "changes", ".jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { scope?: string; operation?: string });
    expect(records.at(-1)).toMatchObject({ scope: "profile", operation: "delete" });
  });

  it("holds profile writes as pending by default, applies them on confirmation and refuses them when off", async () => {
    const { root, dataDir, fake } = await setup();
    const ctx = createFakeContext({ cwd: root });
    const upsert = fake.tools.get("dual_mem_upsert");
    const result = await upsert?.execute(
      "profile-policy-1",
      {
        scope: "profile",
        category: "preference",
        name: PROFILE_DOCUMENT_NAME,
        content: "The user uses tabs.",
      },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBeFalsy();
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain("Pending confirmation");
    const details = result?.details as { pendingId?: string } | undefined;
    expect(details?.pendingId).toMatch(/^pending-\d+$/);
    expect(
      (await readdir(join(dataDir, "profile", "entries")).catch(() => [])).filter((file) =>
        file.endsWith(".md"),
      ),
    ).toHaveLength(0);

    const confirmed = await resolvePendingViaPanel(fake, ctx, "confirm");
    expect(confirmed.message).toContain("Saved");
    expect(
      (await readdir(join(dataDir, "profile", "entries"))).filter((file) => file.endsWith(".md")),
    ).toHaveLength(1);

    const off = await setup({ writePolicy: { profile: "off" } });
    const offUpsert = off.fake.tools.get("dual_mem_upsert");
    const refused = await offUpsert?.execute(
      "profile-policy-2",
      { scope: "profile", category: "preference", name: "x", content: "The user uses spaces." },
      undefined,
      undefined,
      createFakeContext({ cwd: off.root }),
    );
    expect(refused?.isError).toBe(true);
    expect(textOf(refused as { content: Array<{ type: string; text?: string }> })).toContain(
      "writePolicy=off",
    );
    expect(
      (await readdir(join(off.dataDir, "profile", "entries")).catch(() => [])).filter((file) =>
        file.endsWith(".md"),
      ),
    ).toHaveLength(0);
  });

  it("moves entries into and out of the profile library", async () => {
    const { root, dataDir, fake } = await setup({ writePolicy: { profile: "auto" } });
    const ctx = createFakeContext({ cwd: root });
    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "profile-move-1",
      {
        scope: "profile",
        category: "preference",
        name: PROFILE_DOCUMENT_NAME,
        content: "The user likes tea.",
      },
      undefined,
      undefined,
      ctx,
    );
    const move = fake.tools.get("dual_mem_move");
    const out = await move?.execute(
      "profile-move-2",
      { from: "profile", to: "global", name: PROFILE_DOCUMENT_NAME },
      undefined,
      undefined,
      ctx,
    );
    expect(out?.isError).not.toBe(true);
    expect(
      (await readdir(join(dataDir, "global", "entries"))).filter((file) => file.endsWith(".md")),
    ).toHaveLength(1);
    const back = await move?.execute(
      "profile-move-3",
      { from: "global", to: "profile", name: PROFILE_DOCUMENT_NAME },
      undefined,
      undefined,
      ctx,
    );
    expect(back?.isError).not.toBe(true);
    expect(
      (await readdir(join(dataDir, "profile", "entries"))).filter((file) => file.endsWith(".md")),
    ).toHaveLength(1);
    const records = (await readFile(hostScopedPath(dataDir, "changes", ".jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { targetScope?: string });
    expect(records.some((record) => record.targetScope === "profile")).toBe(true);
  });
  it("undoes a profile upsert", async () => {
    const { root, dataDir, fake } = await setup({ writePolicy: { profile: "auto" } });
    const ctx = createFakeContext({ cwd: root });
    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "profile-undo-1",
      {
        scope: "profile",
        category: "preference",
        name: PROFILE_DOCUMENT_NAME,
        content: "The user likes coffee.",
      },
      undefined,
      undefined,
      ctx,
    );
    const command = fake.commands.get("dual-mem") as {
      handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
    };
    await command.handler("undo", ctx as unknown as ExtensionCommandContext);
    const message = ctx.testUi.notifications.at(-1)?.message ?? "";
    expect(message).toContain("Undid upsert on profile");
    expect(
      (await readdir(join(dataDir, "profile", "entries"))).filter((file) => file.endsWith(".md")),
    ).toHaveLength(0);
  });
});
