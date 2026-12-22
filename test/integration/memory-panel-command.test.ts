/**
 * `/dual-mem memory` through the extension command seam: the editor-slot panel
 * lists every library, confirms deletion with `y`, deletes entries directly
 * (independent of the write policy's pending review), refreshes the list and
 * closes cleanly.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

interface SeedEntry {
  readonly name: string;
  readonly slug: string;
  readonly type: string;
  readonly description: string;
  readonly body: string;
}

async function seedEntry(dataDir: string, library: string, entry: SeedEntry): Promise<string> {
  const dir =
    library === "global"
      ? join(dataDir, "global", "entries")
      : join(dataDir, "domains", "shared", library, "entries");
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${entry.slug}.md`);
  await writeFile(
    file,
    `---\nname: ${entry.name}\ndescription: ${entry.description}\ntype: ${entry.type}\ncreated: 2026-01-01T00:00:00.000Z\nmodified: 2026-01-02T00:00:00.000Z\n---\n\n${entry.body}\n`,
    "utf8",
  );
  return file;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

interface RegisteredCommand {
  handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  getArgumentCompletions(prefix: string): Array<{ value: string; label?: string }> | null;
}

interface PanelHandle {
  render(width: number): string[];
  handleInput(data: string): void;
  readonly resultMessage: string | undefined;
  readonly resultOk: boolean;
  readonly selectedName: string | undefined;
  readonly mode: string;
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-memory-panel-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const appleFile = await seedEntry(dataDir, "global", {
    name: "apple",
    slug: "apple",
    type: "preference",
    description: "Likes apples",
    body: "Prefers crisp apples.",
  });
  const bananaFile = await seedEntry(dataDir, "global", {
    name: "banana",
    slug: "banana",
    type: "gotcha",
    description: "Banana note",
    body: "Bananas turn brown quickly.",
  });
  const domainFile = await seedEntry(dataDir, "pi-plugin", {
    name: "plugin-tip",
    slug: "plugin-tip",
    type: "gotcha",
    description: "Plugin tip",
    body: "Reload after editing config.",
  });
  const { agentDir } = await seedUserConfig(root, {
    dataDir,
    project: { key: "local" },
    writePolicy: { global: "off", domain: "confirm" },
    domains: { definitions: { "pi-plugin": "Plugin work" }, defaults: ["pi-plugin"] },
  });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  const command = fake.commands.get("dual-mem") as RegisteredCommand;
  return { root, dataDir, fake, command, appleFile, bananaFile, domainFile };
}

async function openPanel(command: RegisteredCommand, root: string) {
  const ctx = createFakeContext({ cwd: root });
  const running = command.handler("memory", ctx as unknown as ExtensionCommandContext);
  await vi.waitFor(() => expect(ctx.testUi.customComponents.length).toBeGreaterThan(0), {
    timeout: 5_000,
  });
  const panel = ctx.testUi.customComponents[0] as PanelHandle;
  return { ctx, panel, running };
}

async function focusEntry(panel: PanelHandle, name: string): Promise<void> {
  for (let step = 0; step < 10; step += 1) {
    if (panel.selectedName === name) return;
    panel.handleInput("\x1b[B");
  }
  throw new Error(`Could not focus ${name}; focused ${String(panel.selectedName)}`);
}

async function deleteFocused(panel: PanelHandle, libraryLabel: string, name: string) {
  panel.handleInput("d");
  const confirming = panel.render(100).join("\n");
  expect(confirming).toContain(`Delete "${name}" from ${libraryLabel}? Press y to confirm`);
  panel.handleInput("y");
  await vi.waitFor(() => expect(panel.resultMessage).toBeDefined(), { timeout: 5_000 });
  expect(panel.resultOk).toBe(true);
}

describe("/dual-mem memory command", () => {
  it("is offered by autocomplete", async () => {
    const { command } = await setup();
    const completions = command.getArgumentCompletions("");
    expect(completions?.map((item) => item.value)).toContain("memory");
  });

  it("opens the panel, deletes entries from every library and closes with q", async () => {
    const { command, root, appleFile, bananaFile, domainFile } = await setup();
    const { panel, running } = await openPanel(command, root);

    const initial = panel.render(100).join("\n");
    expect(initial).toContain("Memory · 3 entries");
    expect(initial).toContain("[global] preference · apple — Likes apples");
    expect(initial).toContain("[pi-plugin] gotcha · plugin-tip — Plugin tip");

    await focusEntry(panel, "banana");
    await deleteFocused(panel, "Global memory", "banana");
    expect(panel.resultMessage).not.toContain("/dual-mem");
    expect(await exists(bananaFile)).toBe(false);
    expect(await exists(appleFile)).toBe(true);
    expect(await exists(domainFile)).toBe(true);
    await vi.waitFor(
      () => {
        expect(panel.render(100).join("\n")).toContain("Memory · 2 entries");
      },
      { timeout: 5_000 },
    );
    const afterGlobalDelete = panel.render(100).join("\n");
    expect(afterGlobalDelete).toContain("Memory · 2 entries");
    expect(afterGlobalDelete).not.toContain("Banana note");

    // Domain deletion also bypasses `writePolicy.domain: confirm`; the panel's
    // own y confirmation is the only gate.
    await focusEntry(panel, "plugin-tip");
    await deleteFocused(panel, "Domain pi-plugin — Plugin work", "plugin-tip");
    expect(await exists(domainFile)).toBe(false);
    await vi.waitFor(
      () => {
        expect(panel.render(100).join("\n")).toContain("Memory · 1 entry");
      },
      { timeout: 5_000 },
    );

    await focusEntry(panel, "apple");
    await deleteFocused(panel, "Global memory", "apple");
    expect(await exists(appleFile)).toBe(false);
    await vi.waitFor(
      () => {
        const empty = panel.render(100).join("\n");
        expect(empty).toContain("Memory · 0 entries");
        expect(empty).toContain("No memories.");
        expect(panel.selectedName).toBeUndefined();
      },
      { timeout: 5_000 },
    );

    panel.handleInput("q");
    await running;
  });

  it("cancels a delete with any key other than y and leaves files untouched", async () => {
    const { command, root, bananaFile } = await setup();
    const { panel, running } = await openPanel(command, root);
    await focusEntry(panel, "banana");
    panel.handleInput("d");
    expect(panel.render(100).join("\n")).toContain(
      'Delete "banana" from Global memory? Press y to confirm',
    );
    panel.handleInput("n");
    expect(panel.resultMessage).toBeUndefined();
    expect(await exists(bananaFile)).toBe(true);
    panel.handleInput("e");
    panel.handleInput("x");
    expect(await exists(bananaFile)).toBe(true);
    panel.handleInput("\x1b");
    await running;
  });

  it("opens detail from the list and closes from there", async () => {
    const { command, root } = await setup();
    const { panel, running } = await openPanel(command, root);
    await focusEntry(panel, "apple");
    panel.handleInput("\r");
    expect(panel.mode).toBe("detail");
    const detail = panel.render(100).join("\n");
    expect(detail).toContain("Library");
    expect(detail).toContain("Global memory");
    expect(detail).toContain("Prefers crisp apples.");
    panel.handleInput("\x1b");
    expect(panel.mode).toBe("list");
    panel.handleInput("q");
    await running;
  });
});
