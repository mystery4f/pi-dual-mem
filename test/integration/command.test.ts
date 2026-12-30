/**
 * `/dual-mem status` and `/dual-mem show` need to surface every library path,
 * its entry count, invalid entry files and snapshot lag without breaking when a
 * library is empty.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";

const ESC = String.fromCharCode(27);
function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
}

import { SCHEMA_URL } from "../../src/config.js";
import piDualMemExtension from "../../src/index.js";
import { ReviewStore } from "../../src/review-store.js";
import { seedUserConfig } from "../support/config.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
  createMouseEvent,
} from "../support/fake-pi.js";
import { resolvePendingViaPanel } from "../support/pending-panel.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.map((root) =>
      rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    ),
  );
  roots.length = 0;
});

async function setup(config: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-command-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...config });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  const ctx = createFakeContext({ cwd: root, sessionId: "command-session" });
  return { root, dataDir, fake, ctx };
}

async function runCommand(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  args: string,
): Promise<string> {
  const command = fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  };
  await command.handler(args, ctx as unknown as ExtensionCommandContext);
  return ctx.testUi.notifications.at(-1)?.message ?? "";
}

async function upsertEntry(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  id: string,
  params: Record<string, unknown>,
): Promise<void> {
  const upsert = fake.tools.get("dual_mem_upsert");
  const result = await upsert?.execute(id, params, undefined, undefined, ctx);
  if (result?.isError === true) {
    throw new Error(`upsert failed: ${JSON.stringify(result.details)}`);
  }
}
async function snapshotData(dataDir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (entries === null) return;
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.set(path, (await readFile(path)).toString("base64"));
    }
  };
  await walk(dataDir);
  return files;
}

describe("/dual-mem status", () => {
  it("prints every library, entry counts, invalid files and snapshot lag", async () => {
    const { dataDir, fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "cmd-1", {
      scope: "global",
      category: "preference",
      name: "pnpm",
      content: "use pnpm",
    });
    await upsertEntry(fake, ctx, "cmd-2", {
      category: "architecture",
      name: "vitest",
      content: "uses vitest",
    });
    await writeFile(join(dataDir, "global", "entries", "broken.md"), "not frontmatter\n", "utf8");
    const event = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", event, ctx);
    await upsertEntry(fake, ctx, "cmd-3", {
      scope: "global",
      category: "convention",
      name: "tests-first",
      content: "run tests before commit",
    });

    const message = await runCommand(fake, ctx, "status");
    expect(message).toContain("pi-dual-mem status");
    expect(message).toContain("Global memory");
    expect(message).toContain("This project (self domain)");
    expect(message).toContain(join(dataDir, "global", "entries"));
    expect(message).toContain("entries: 2");
    expect(message).toContain("invalid files: 1");
    expect(message).toContain(
      "snapshot: profile 0 (0 behind disk), global 1 (1 behind disk), domains 1 (0 behind disk)",
    );
  });

  it("marks a domain activated by detection with its reason", async () => {
    const { root, fake, ctx } = await setup();
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ pi: { extensions: ["./index.ts"] } }),
      "utf8",
    );
    const message = await runCommand(fake, ctx, "status");
    expect(message).toContain(
      "Domain pi-plugin — Pi extension and plugin development and runtime behavior: extension API, tool/command/prompt-section registration, card and panel rendering, settings and env keys, package layout, and startup or load failures (extension load/parse errors, conflict markers in a locally installed plugin checkout). Never facts about one specific plugin's product behavior or project-specific paths. (auto: package.json pi manifest)",
    );
  });
  it("shows snapshot budget hidden and over-limit counts", async () => {
    const { fake, ctx } = await setup({ limits: { injection: 20 } });
    const event = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", event, ctx);
    const message = await runCommand(fake, ctx, "status");
    expect(message).toMatch(
      /budget: \d+ \/ 20 characters, hidden 0 entries, over limit by \d+ characters/,
    );
  });

  it("reports near-full index usage in status and audit", async () => {
    const { fake, ctx } = await setup({ limits: { index: 30 } });
    await upsertEntry(fake, ctx, "near-1", {
      scope: "global",
      category: "gotcha",
      name: "near",
      description: "1234567890",
      content: "short",
    });
    const status = await runCommand(fake, ctx, "status");
    expect(status).toContain("near full");
    const audit = await runCommand(fake, ctx, "audit");
    expect(audit).toContain("index is near full");
  });
});

describe("/dual-mem show", () => {
  it("shows global entries only when asked for global", async () => {
    const { fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "show-1", {
      scope: "global",
      category: "preference",
      name: "pnpm",
      content: "use pnpm",
    });
    await upsertEntry(fake, ctx, "show-2", {
      category: "architecture",
      name: "vitest",
      content: "uses vitest",
    });

    const message = await runCommand(fake, ctx, "show global");
    expect(message).toContain("<dual-mem-global>");
    expect(message).toContain("- pnpm — use pnpm");
    expect(message).toContain("</dual-mem-global>");
    expect(message).not.toContain("<dual-mem-profile>");
    expect(message).not.toContain("<dual-mem-domains>");
  });

  it("renders the injected sections in order: global before domains", async () => {
    const { fake, ctx } = await setup({
      domains: {
        definitions: { rust: "Rust services" },
        defaults: ["rust", "git"],
      },
    });
    await upsertEntry(fake, ctx, "show-g", {
      scope: "global",
      category: "preference",
      name: "pnpm",
      content: "use pnpm",
    });
    await upsertEntry(fake, ctx, "show-s", {
      category: "architecture",
      name: "vitest",
      content: "uses vitest",
    });
    await upsertEntry(fake, ctx, "show-r", {
      scope: "domain",
      domain: "rust",
      category: "gotcha",
      name: "cargo",
      content: "cargo build",
    });
    const message = await runCommand(fake, ctx, "show");
    const globalAt = message.indexOf("<dual-mem-global>");
    const domainsAt = message.indexOf("<dual-mem-domains>");
    expect(globalAt).toBeGreaterThanOrEqual(0);
    expect(domainsAt).toBeGreaterThan(globalAt);
    expect(message).toContain("</dual-mem-domains>");
    expect(message).toMatch(/## domains\/self\n> /);
    expect(message).toContain("### rust\n\ngotcha:\n- cargo — cargo build");
    expect(message).not.toContain("### global");
  });

  it("prints usage for an unknown target", async () => {
    const { fake, ctx } = await setup();
    const message = await runCommand(fake, ctx, "show everything");
    expect(message).toContain('Unknown library "everything"');
  });
});

describe("/dual-mem argument completion", () => {
  it("offers subcommands, show targets and domain actions", async () => {
    const { fake } = await setup();
    const command = fake.commands.get("dual-mem") as {
      getArgumentCompletions(prefix: string): { value: string }[] | null;
    };
    const values = (prefix: string): string[] =>
      (command.getArgumentCompletions(prefix) ?? []).map((item) => item.value);
    expect(values("")).toEqual(
      expect.arrayContaining([
        "status",
        "show",
        "domains",
        "domain",
        "refresh",
        "log",
        "undo",
        "pending",
        "dream-nightly",
        "dream-retry",
        "dream-reset",
        "dream-view",
        "config",
        "config-fill",
      ]),
    );
    expect(values("")).not.toContain("confirm");
    expect(values("")).not.toContain("reject");
    expect(values("")).not.toContain("dream-run");
    expect(values("sh")).toEqual(["show"]);
    expect(values("show ")).toEqual(expect.arrayContaining(["all", "global", "self"]));
    expect(values("show g")).toEqual(["global", "git"]);
    expect(values("domain ")).toEqual(["new"]);
    expect(values("config ")).toEqual([]);
    expect(values("config-f")).toEqual(["config-fill"]);
    expect(values("zz")).toEqual([]);
  });

  it("lists dream-retry and dream-reset in the command usage text", async () => {
    const { fake, ctx } = await setup();
    const message = await runCommand(fake, ctx, "unknown-subcommand");
    expect(message).toContain("/dual-mem dream-nightly");
    expect(message).not.toContain("/dual-mem dream-run");
    expect(message).toContain("/dual-mem dream-retry");
    expect(message).toContain("/dual-mem dream-reset");
  });

  it("removes the old dream-run command without an alias", async () => {
    const { fake, ctx } = await setup();
    const message = await runCommand(fake, ctx, "dream-run focus");
    expect(message).toContain("Usage: /dual-mem status");
    expect(message).not.toContain("Dream is not configured.");
    expect(message).not.toContain("/dual-mem dream-run");
  });

  it("rejects dream-reset arguments with usage and no reset notification", async () => {
    const { fake, ctx } = await setup();
    const message = await runCommand(fake, ctx, "dream-reset extra");
    expect(message).toContain("Usage: /dual-mem dream-reset (no arguments)");
    expect(ctx.testUi.notifications.filter((item) => item.message.includes("reset"))).toHaveLength(
      1,
    );
  });
});

describe("status widget", () => {
  it("starts folded with usage percentages and toggles the expanded card on left click", async () => {
    const { root, fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "status-1", {
      scope: "global",
      category: "preference",
      name: "pnpm",
      content: "x".repeat(400),
    });
    const sessionCtx = createFakeContext({ cwd: root, sessionId: "status-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, sessionCtx);
    const component = sessionCtx.testUi.widgetComponents.get("pi-dual-mem-status");
    expect(component).toBeDefined();
    if (component === undefined) throw new Error("missing status widget component");

    const foldedLine = component.render(120).join("\n");
    const foldedPlain = stripAnsi(foldedLine);
    expect(foldedPlain).toMatch(/P \d+% · mem G \d+% · S 0%/);
    expect(foldedPlain).toContain("domains 1");
    expect(foldedLine).not.toContain("● self");
    expect(foldedLine).toContain(
      `${ESC}[38;2;118;129;134mdomains${ESC}[0m ${ESC}[38;2;104;183;141m1${ESC}[0m`,
    );
    expect(foldedLine).toContain(`${ESC}[38;2;118;129;134mmem G${ESC}[0m`);

    expect(component.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    expect(sessionCtx.testUi.widgetRenderRequests).toBe(1);

    const expandedLines = component.render(120);
    expect(expandedLines.length).toBeGreaterThan(1);
    const expandedLine = expandedLines.join("\n");
    const expandedPlain = stripAnsi(expandedLine);
    expect(expandedPlain).toMatch(/P \d+% · mem G [1-9]\d*% · S 0%/);
    expect(expandedPlain).toContain("domains  ● profile  ● self");
    expect(expandedLine).not.toContain("…");
    expect(expandedLine).toContain(`${ESC}[38;2;118;129;134mmem G${ESC}[0m`);
    expect(expandedLine).toContain("● self");

    expect(component.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    expect(sessionCtx.testUi.widgetRenderRequests).toBe(2);
    const collapsedAgain = component.render(120).join("\n");
    expect(stripAnsi(collapsedAgain)).toMatch(/P \d+% · mem G \d+% · S 0%/);
    expect(stripAnsi(collapsedAgain)).toContain("domains 1");
    expect(collapsedAgain).not.toContain("● self");
    expect(sessionCtx.testUi.statuses.has("pi-dual-mem")).toBe(false);
  });
  it("shows active shared domains as colored badges once expanded", async () => {
    const { root, fake } = await setup({
      project: { key: "local" },
      domains: {
        definitions: {
          "pi-plugin": "Building pi extensions",
          "code-style": "Shared code style notes",
        },
        defaults: ["pi-plugin", "code-style"],
      },
    });
    const sessionCtx = createFakeContext({ cwd: root, sessionId: "status-domains-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, sessionCtx);
    const component = sessionCtx.testUi.widgetComponents.get("pi-dual-mem-status");
    expect(component).toBeDefined();
    if (component === undefined) throw new Error("missing status widget component");

    const collapsedLine = component.render(120).join("\n");
    const collapsedPlain = stripAnsi(collapsedLine);
    expect(collapsedPlain).toContain("P 0% · mem G 0% · S 0% · D 0%");
    expect(collapsedPlain).toContain("domains 3");
    expect(collapsedLine).toContain(
      `${ESC}[38;2;118;129;134mdomains${ESC}[0m ${ESC}[38;2;104;183;141m3${ESC}[0m`,
    );

    expect(component.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    const line = component.render(120).join("\n");
    const plain = stripAnsi(line);
    expect(plain).toMatch(/P \d+% · mem G \d+% · S \d+% · D \d+%/);
    expect(plain).toContain("domains  ● profile  ● self  ● pi-plugin  ● code-style");
    expect(plain).not.toContain("domains 3");
    expect(line).toContain("● self");
    expect(line).toContain("● pi-plugin");
    expect(line).toContain("● code-style");
    expect(line).toContain("\x1b[38;2;");
    expect(component.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    const collapsedAgain = stripAnsi(component.render(120).join("\n"));
    expect(collapsedAgain).toContain("P 0% · mem G 0% · S 0% · D 0%");
    expect(collapsedAgain).toContain("domains 3");
    expect(sessionCtx.testUi.statuses.has("pi-dual-mem")).toBe(false);
  });
  it("renders width-bounded folded and expanded rows at 120, 80, 40 and 20 columns", async () => {
    const { root, fake } = await setup({
      project: { key: "local" },
      domains: {
        definitions: { "pi-plugin": "Building pi extensions" },
        defaults: ["pi-plugin"],
      },
    });
    const sessionCtx = createFakeContext({ cwd: root, sessionId: "status-width-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, sessionCtx);
    const component = sessionCtx.testUi.widgetComponents.get("pi-dual-mem-status");
    expect(component).toBeDefined();
    if (component === undefined) throw new Error("missing status widget component");

    for (const width of [120, 80, 40, 20]) {
      const lines = component.render(width);
      expect(lines).toHaveLength(3);
      for (const line of lines) {
        expect(line).not.toContain("\n");
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
        expect(line).toContain(`${ESC}[38;2;`);
      }
      const line = lines.join("\n");
      const plain = stripAnsi(line);
      expect(plain).toContain("mem G");
      expect(plain).toContain("%");
    }

    expect(component.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    for (const width of [120, 80, 40, 20]) {
      const lines = component.render(width);
      expect(lines.length).toBeGreaterThanOrEqual(2);
      const joined = lines.join("\n");
      expect(joined).not.toContain("\r");
      for (const line of lines) {
        expect(line).not.toContain("\n");
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
        expect(line).toContain(`${ESC}[38;2;`);
      }
      const plain = stripAnsi(joined);
      expect(plain).toContain("%");
      expect(plain).toContain("domains");
    }

    for (const width of [120, 80]) {
      const plain = stripAnsi(component.render(width).join("\n"));
      expect(plain).toContain("● self");
      expect(plain).toContain("● pi-plugin");
      expect(plain).not.toContain("…");
    }

    const mediumExpanded = stripAnsi(component.render(40).join("\n"));
    expect(mediumExpanded).toContain("P 0% · mem G 0% · S 0% · D 0%");
    expect(mediumExpanded).toContain("domains  ● profile  ● self  +1");
    expect(mediumExpanded).not.toContain("…");

    const tinyLines = component.render(20);
    const tinyPlain = stripAnsi(tinyLines.join("\n"));
    expect(tinyPlain).toContain("P 0%");
    expect(tinyPlain).toContain("…");
    expect(tinyPlain.match(/╭/g)?.length).toBe(2);
    expect(stripAnsi(tinyLines.join("\n"))).toContain("domains 2");

    expect(component.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    const foldedAgain = component.render(120);
    expect(foldedAgain).toHaveLength(3);
    const foldedAgainText = stripAnsi(foldedAgain.join("\n"));
    expect(foldedAgainText).toMatch(/P 0% · mem G 0% · S 0% · D 0%/);
    expect(foldedAgainText).toContain("domains 2");
    expect(foldedAgainText).not.toContain("● self");
    expect(sessionCtx.testUi.statuses.has("pi-dual-mem")).toBe(false);
  });
  it("keeps the expanded state when the widget is rebuilt by a refresh", async () => {
    const { root, fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "status-refresh", {
      scope: "global",
      category: "preference",
      name: "refresh",
      content: "remember",
    });
    const sessionCtx = createFakeContext({ cwd: root, sessionId: "status-refresh-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, sessionCtx);
    const first = sessionCtx.testUi.widgetComponents.get("pi-dual-mem-status");
    expect(first).toBeDefined();
    if (first === undefined) throw new Error("missing status widget component");
    expect(first.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    expect(stripAnsi(first.render(120).join("\n"))).toContain("● self");

    await fake.emit("session_start", { type: "session_start", reason: "resume" }, sessionCtx);
    const rebuilt = sessionCtx.testUi.widgetComponents.get("pi-dual-mem-status");
    expect(rebuilt).toBeDefined();
    if (rebuilt === undefined) throw new Error("missing status widget component");
    expect(rebuilt).not.toBe(first);
    const plain = stripAnsi(rebuilt.render(120).join("\n"));
    expect(plain).toContain("%");
    expect(plain).toContain("domains");
    expect(plain).toContain("● self");

    expect(rebuilt.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    const collapsedAgain = rebuilt.render(120);
    expect(collapsedAgain).toHaveLength(3);
    const collapsedAgainText = stripAnsi(collapsedAgain.join("\n"));
    expect(collapsedAgainText).toMatch(/P \d+% · mem G \d+% · S 0%/);
    expect(collapsedAgainText).not.toContain("● self");
  });
});

describe("changes, undo and dates", () => {
  it("shows dates, lists changes and undoes the latest write", async () => {
    const { dataDir, fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "change-1", {
      scope: "global",
      category: "preference",
      name: "pnpm",
      content: "use pnpm",
    });

    const log = await runCommand(fake, ctx, "log 5");
    expect(log).toContain("upsert");
    expect(log).toContain("pnpm");

    await runCommand(fake, ctx, "undo");
    const after = await runCommand(fake, ctx, "show global");
    expect(after).not.toContain("use pnpm");
    const files = (await readdir(join(dataDir, "global", "entries"))).filter((file) =>
      file.endsWith(".md"),
    );
    expect(files).toHaveLength(0);
  });

  it("skips an already undone change when undoing again", async () => {
    const { fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "undo-1", {
      scope: "global",
      category: "gotcha",
      name: "first",
      content: "first fact",
    });
    await upsertEntry(fake, ctx, "undo-2", {
      scope: "global",
      category: "gotcha",
      name: "second",
      content: "second fact",
    });

    await runCommand(fake, ctx, "undo");
    await runCommand(fake, ctx, "undo");
    const show = await runCommand(fake, ctx, "show global");
    expect(show).not.toContain("first fact");
    expect(show).not.toContain("second fact");
    const log = await runCommand(fake, ctx, "log 10");
    expect(log.match(/undo of/g)).toHaveLength(2);
  });
});

describe("/dual-mem domain new", () => {
  it("writes the same settings shape as the tool and keeps a backup", async () => {
    const { root, fake, ctx } = await setup();
    const configPath = join(root, "agent", "pi-dual-mem.json");
    const original = `${JSON.stringify({ $schema: SCHEMA_URL, dataDir: join(root, "data") }, null, 2)}
`;
    await writeFile(configPath, original, "utf8");
    const message = await runCommand(fake, ctx, "domain new pi-plugin Building pi extensions");
    expect(message).toContain('Created domain "pi-plugin".');
    expect(message).toContain(`Config: ${configPath}`);
    const config = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
    expect(config).toEqual({
      $schema: SCHEMA_URL,
      dataDir: join(root, "data"),
      domains: { definitions: { "pi-plugin": "Building pi extensions" } },
    });
    expect(await readFile(`${configPath}.bak`, "utf8")).toBe(original);
    const again = await runCommand(fake, ctx, "domain new pi-plugin Other");
    expect(again).toContain("already defined");
  });
});

describe("/dual-mem domain update", () => {
  it("updates a defined domain description and refuses an unknown one", async () => {
    const { root, fake, ctx } = await setup();
    const configPath = join(root, "agent", "pi-dual-mem.json");
    const original = `${JSON.stringify(
      {
        $schema: SCHEMA_URL,
        dataDir: join(root, "data"),
        domains: { definitions: { rust: "Rust services" } },
      },
      null,
      2,
    )}\n`;
    await writeFile(configPath, original, "utf8");
    const message = await runCommand(fake, ctx, "domain update rust Rust services and tooling");
    expect(message).toContain('Updated domain "rust".');
    const config = JSON.parse(await readFile(configPath, "utf8")) as {
      domains: { definitions: Record<string, string> };
    };
    expect(config.domains.definitions.rust).toBe("Rust services and tooling");
    expect(await readFile(`${configPath}.bak`, "utf8")).toBe(original);
    const unknown = await runCommand(fake, ctx, "domain update ghost Nothing here");
    expect(unknown).toContain("not defined");
  });
});

describe("/dual-mem config-fill", () => {
  it("fills missing defaults into the user config and preserves existing values", async () => {
    const { root, fake, ctx } = await setup({ limits: { index: 500 }, customKey: "keep" });
    const configPath = join(root, "agent", "pi-dual-mem.json");
    const original = await readFile(configPath, "utf8");
    const message = await runCommand(fake, ctx, "config-fill");
    expect(message).toContain("Filled ");
    expect(message).toContain(configPath);
    expect(message).toContain("$schema");
    const config = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
    expect(config.$schema).toBe(SCHEMA_URL);
    expect(config.limits).toEqual({
      index: 500,
      injection: 30000,
      entryBody: 4000,
      description: 200,
    });
    expect(config.customKey).toBe("keep");
    const dream = config.dream as Record<string, unknown>;
    expect(dream.model).toBeNull();
    expect(dream.nightly).toEqual({ enabled: false, at: "03:00" });
    expect(config.writePolicy).toEqual({ global: "auto", domain: "auto", profile: "confirm" });
    expect(await readFile(`${configPath}.bak`, "utf8")).toBe(original);
    const again = await runCommand(fake, ctx, "config-fill");
    expect(again).toContain("already has every default key");
    expect(await runCommand(fake, ctx, "config fill")).toContain("Usage: /dual-mem");
  });
});

describe("/dual-mem config panel", () => {
  it("opens the editor-slot panel, saves through the draft writer and notifies", async () => {
    const { root, fake, ctx } = await setup();
    const configPath = join(root, "agent", "pi-dual-mem.json");
    const command = fake.commands.get("dual-mem") as {
      handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
    };
    const pending = command.handler("config", ctx as unknown as ExtensionCommandContext);
    interface PanelLike {
      render(width: number): string[];
      handleInput(data: string): void;
    }
    let panel: PanelLike | undefined;
    for (let attempt = 0; attempt < 2_000 && panel === undefined; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      panel = ctx.testUi.customComponents[0] as PanelLike | undefined;
    }
    expect(panel).toBeDefined();
    if (panel === undefined) return;
    const screen = (): string => panel?.render(140).join("\n") ?? "";
    for (let step = 0; step < 60 && !screen().includes("❯ Heuristic curation"); step += 1) {
      panel.handleInput("\x1b[B");
    }
    expect(screen()).toContain("❯ Heuristic curation");
    panel.handleInput("\r");
    panel.handleInput("s");
    let config: Record<string, unknown> | undefined;
    for (let attempt = 0; attempt < 2_000; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      try {
        config = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
        const curate = config.curate as { heuristics?: boolean } | undefined;
        if (curate?.heuristics === false) break;
      } catch {
        // The save is still in flight.
      }
    }
    expect((config?.curate as { heuristics?: boolean } | undefined)?.heuristics).toBe(false);
    for (let attempt = 0; attempt < 2_000; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (screen().includes("Saved.") && !screen().includes("(unsaved)")) break;
    }
    panel.handleInput(ESC);
    await pending;
    expect(
      ctx.testUi.notifications.some((entry) =>
        entry.message.includes(`Saved config: ${configPath}`),
      ),
    ).toBe(true);
    expect(
      ctx.testUi.notifications.some((entry) => entry.message.includes(`Backup: ${configPath}.bak`)),
    ).toBe(true);
    expect(JSON.parse(await readFile(`${configPath}.bak`, "utf8"))).toEqual({
      dataDir: join(root, "data"),
    });
  }, 90_000);
});

describe("/dual-mem audit", () => {
  it("lists suspicious entries without changing any file", async () => {
    const { dataDir, fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "audit-1", {
      scope: "global",
      category: "gotcha",
      name: "doc pointer",
      content: "see docs/adr/0001 for the decision",
    });
    await upsertEntry(fake, ctx, "audit-2", {
      scope: "global",
      category: "gotcha",
      name: "huge fact",
      content: "y".repeat(2500),
    });
    await upsertEntry(fake, ctx, "audit-3", {
      scope: "global",
      category: "gotcha",
      name: "clean fact",
      content: "short and stable",
    });
    const entriesDir = join(dataDir, "global", "entries");
    const before = (await readdir(entriesDir)).sort();
    const message = await runCommand(fake, ctx, "audit");
    expect(message).toContain("pi-dual-mem audit (read-only");
    expect(message).toContain("doc pointer");
    expect(message).toContain("docs/adr or docs/scope path");
    expect(message).toContain("huge fact");
    expect(message).toContain("2500 characters");
    expect(message).not.toContain("clean fact");
    const after = (await readdir(entriesDir)).sort();
    expect(after).toEqual(before);
  });

  it("reports a duplicate name across libraries", async () => {
    const { fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "dup-1", {
      scope: "global",
      category: "gotcha",
      name: "duplicate fact",
      content: "global fact",
    });
    await upsertEntry(fake, ctx, "dup-2", {
      category: "gotcha",
      name: "duplicate fact",
      content: "self fact",
    });
    const message = await runCommand(fake, ctx, "audit");
    expect(message).toContain("same name in several libraries");
    expect(message).toContain("global: duplicate fact");
    expect(message).toContain("self: duplicate fact");
  });

  it("reports a 68-entry over-limit store in status and audit", async () => {
    const { dataDir, fake, ctx } = await setup();
    const entriesDir = join(dataDir, "global", "entries");
    await mkdir(entriesDir, { recursive: true });
    const description = "d".repeat(190);
    for (let index = 0; index < 68; index += 1) {
      const id = String(index).padStart(2, "0");
      await writeFile(
        join(entriesDir, `entry-${id}.md`),
        [
          "---",
          `name: entry-${id}`,
          `description: ${description}`,
          "type: gotcha",
          "created: 2026-01-01T00:00:00.000Z",
          "modified: 2026-01-01T00:00:00.000Z",
          "---",
          "",
          "fact",
          "",
        ].join("\n"),
        "utf8",
      );
    }
    const status = await runCommand(fake, ctx, "status");
    expect(status).toContain("over limit by");
    expect(status).toMatch(/index: \d+ \/ 12000 characters \(100%\)/);
    const audit = await runCommand(fake, ctx, "audit");
    expect(audit).toContain("over the 12000-character limit");
    expect(audit).toContain("merge or delete entries first");
  });
});

describe("/dual-mem pending queue", () => {
  it("rejects a pending write without touching any memory library", async () => {
    const { dataDir, fake, ctx } = await setup({ writePolicy: { global: "confirm" } });
    const upsert = fake.tools.get("dual_mem_upsert");
    const result = await upsert?.execute(
      "reject-1",
      { scope: "global", category: "preference", name: "pnpm", content: "use pnpm" },
      undefined,
      undefined,
      ctx,
    );
    const details = result?.details as { pendingId?: string };
    expect(details.pendingId).toMatch(/^pending-\d+$/);
    const before = await snapshotData(dataDir);

    const rejected = await resolvePendingViaPanel(fake, ctx, "reject");
    expect(rejected.type).toBe("info");
    expect(rejected.message).toContain(`Rejected pending write ${details.pendingId}`);
    const after = await snapshotData(dataDir);
    expect([...after.entries()]).toEqual([...before.entries()]);
  });

  it("removes the standalone confirm and reject subcommands", async () => {
    const { fake, ctx } = await setup();
    expect(await runCommand(fake, ctx, "confirm pending-1")).toContain("Usage: /dual-mem");
    expect(await runCommand(fake, ctx, "reject pending-1")).toContain("Usage: /dual-mem");
  });

  it("shows the unified pending summary in status", async () => {
    const { fake, ctx } = await setup({ writePolicy: { global: "confirm" } });
    expect(await runCommand(fake, ctx, "status")).toContain("pending: 0");
    const upsert = fake.tools.get("dual_mem_upsert");
    const params = { scope: "global", category: "preference", name: "pnpm", content: "use pnpm" };
    await upsert?.execute("pending-1", params, undefined, undefined, ctx);
    await upsert?.execute("pending-2", params, undefined, undefined, ctx);
    const message = await runCommand(fake, ctx, "status");
    expect(message).toContain("pending: 2 (shared 0 · local 2)");
  });
});

describe("/dual-mem pending panel", () => {
  it("opens the panel, confirms the focused item on y and notifies when empty", async () => {
    const { fake, ctx } = await setup({ writePolicy: { global: "confirm" } });
    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "panel-1",
      { scope: "global", category: "preference", name: "pnpm", content: "use pnpm" },
      undefined,
      undefined,
      ctx,
    );
    const running = runCommand(fake, ctx, "pending");
    await vi.waitFor(() => expect(ctx.testUi.customComponents.length).toBe(1));
    const panel = ctx.testUi.customComponents[0] as {
      render(width: number): string[];
      handleInput(data: string): void;
    };
    const rendered = panel.render(100).join("\n");
    expect(rendered).toContain("1 pending");
    expect(rendered).toContain("pending-1");
    panel.handleInput("y");
    expect(await running).toContain("No pending writes.");
    expect(await runCommand(fake, ctx, "status")).toContain("pending: 0");
  });

  it("closes the empty panel on Esc without changing libraries", async () => {
    const { fake, ctx } = await setup();
    const running = runCommand(fake, ctx, "pending");
    await vi.waitFor(() => expect(ctx.testUi.customComponents.length).toBe(1));
    const panel = ctx.testUi.customComponents[0] as {
      render(width: number): string[];
      handleInput(data: string): void;
    };
    expect(panel.render(80).join("\n")).toContain("No pending writes.");
    panel.handleInput("\x1b");
    expect(await running).toContain("No pending writes.");
  });

  it("shows the pending count on the collapsed status widget", async () => {
    const { root, fake, ctx } = await setup({ writePolicy: { global: "confirm" } });
    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "widget-pending",
      { scope: "global", category: "preference", name: "pnpm", content: "use pnpm" },
      undefined,
      undefined,
      ctx,
    );
    const sessionCtx = createFakeContext({ cwd: root, sessionId: "pending-status-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, sessionCtx);
    const component = sessionCtx.testUi.widgetComponents.get("pi-dual-mem-status");
    expect(component).toBeDefined();
    if (component === undefined) throw new Error("missing status widget component");
    const collapsed = stripAnsi(component.render(120).join("\n"));
    expect(collapsed).toContain("pending 1");

    expect(component.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    const expanded = stripAnsi(component.render(120).join("\n"));
    expect(expanded).toContain("pending: 1 (shared 0 · local 1)");
    expect(expanded).not.toContain("/dual-mem pending");
  });

  it("shows the same pending summary in the status widget and status command", async () => {
    const { root, dataDir, fake, ctx } = await setup({
      project: { key: "consistency-project" },
      writePolicy: { global: "confirm" },
    });
    const reviewStore = new ReviewStore(dataDir);
    await reviewStore.saveCandidate("consistency-project", {
      action: "upsert",
      scope: "global",
      category: "convention",
      name: "shared-consistency",
      description: "shared candidate",
      content: "Use pnpm in this repository.",
      reason: "test",
    });
    await upsertEntry(fake, ctx, "local-pending", {
      scope: "global",
      category: "preference",
      name: "local-note",
      description: "local pending note",
      content: "use pnpm for installs",
    });
    const sessionCtx = createFakeContext({ cwd: root, sessionId: "consistency-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, sessionCtx);
    const component = sessionCtx.testUi.widgetComponents.get("pi-dual-mem-status");
    expect(component).toBeDefined();
    if (component === undefined) throw new Error("missing status widget component");
    const collapsed = stripAnsi(component.render(120).join("\n"));
    expect(collapsed).toContain("pending 2");
    expect(component.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    const expanded = stripAnsi(component.render(120).join("\n"));
    expect(expanded).toContain("pending: 2 (shared 1 · local 1)");
    const status = await runCommand(fake, ctx, "status");
    expect(status).toContain("pending: 2 (shared 1 · local 1)");
  });

  it("reconciles shared candidates and shows stale notices when another session handles them", async () => {
    const { dataDir, fake, ctx } = await setup({ project: { key: "shared-panel-project" } });
    const reviewStore = new ReviewStore(dataDir);
    const first = await reviewStore.saveCandidate("shared-panel-project", {
      action: "upsert",
      scope: "global",
      category: "convention",
      name: "shared-first",
      description: "first shared candidate",
      content: "Use pnpm in this repository.",
      reason: "test",
    });
    const status = await runCommand(fake, ctx, "status");
    expect(status).toContain("pending: 1 (shared 1 · local 0)");
    expect(status).not.toContain("provisional pending");

    const start = ctx.testUi.customComponents.length;
    const running = runCommand(fake, ctx, "pending");
    await vi.waitFor(() => expect(ctx.testUi.customComponents.length).toBeGreaterThan(start), {
      timeout: 5_000,
    });
    const panel = ctx.testUi.customComponents[start] as {
      render(width: number): string[];
      handleInput(data: string): void;
      readonly resultMessage: string | undefined;
    };
    const rendered = panel.render(120).join("\n");
    expect(rendered).toContain("1 pending");
    expect(rendered).toContain("shared");
    expect(rendered).toContain("proposal-only");

    await reviewStore.recordDecision("shared-panel-project", first.id, {
      outcome: "confirmed",
      at: new Date().toISOString(),
      by: "user",
    });
    panel.handleInput("y");
    await vi.waitFor(() => expect(panel.resultMessage ?? "").toContain("is stale"), {
      timeout: 5_000,
    });
    const staleView = panel.render(120).join("\n");
    expect(staleView).toContain("is stale");
    expect(staleView).toContain("Pending review");
    panel.handleInput("\x1b");
    expect(await running).toContain("No pending writes.");
    expect(await runCommand(fake, ctx, "status")).toContain("pending: 0");

    const second = await reviewStore.saveCandidate("shared-panel-project", {
      action: "upsert",
      scope: "global",
      category: "convention",
      name: "shared-second",
      description: "second shared candidate",
      content: "Run tests before committing.",
      reason: "test",
    });
    expect(await runCommand(fake, ctx, "status")).toContain("pending: 1 (shared 1 · local 0)");
    const start2 = ctx.testUi.customComponents.length;
    const running2 = runCommand(fake, ctx, "pending");
    await vi.waitFor(() => expect(ctx.testUi.customComponents.length).toBeGreaterThan(start2), {
      timeout: 5_000,
    });
    const panel2 = ctx.testUi.customComponents[start2] as {
      render(width: number): string[];
      handleInput(data: string): void;
      readonly resultMessage: string | undefined;
    };
    await reviewStore.recordDecision("shared-panel-project", second.id, {
      outcome: "rejected",
      at: new Date().toISOString(),
      by: "user",
    });
    panel2.handleInput("r");
    panel2.handleInput("0");
    await vi.waitFor(() => expect(panel2.resultMessage ?? "").toContain("is stale"), {
      timeout: 5_000,
    });
    expect(panel2.render(120).join("\n")).toContain("is stale");
    expect(panel2.render(120).join("\n")).toContain("Pending review");
    panel2.handleInput("\x1b");
    expect(await running2).toContain("No pending writes.");
    const finalStatus = await runCommand(fake, ctx, "status");
    expect(finalStatus).toContain("pending: 0");
    expect(finalStatus).toContain("legacy refused: 1");
  });
});
