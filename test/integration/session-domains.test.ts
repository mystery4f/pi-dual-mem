/**
 * Session-level `/dual-mem domains`: selection is stored in the session log,
 * refreshes the frozen snapshot for the next turn, leaves project settings
 * untouched, and a new session falls back to project defaults.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { DomainSelector } from "../../src/ui/domain-selector.js";
import { seedProjectConfig, seedUserConfig } from "../support/config.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-domains-"));
  roots.push(root);
  const realRoot = await realpath(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, {
    dataDir,
    domains: {
      definitions: {
        "pi-plugin": "Building pi extensions and plugins",
        git: "Git conventions",
        typescript: "TypeScript conventions",
      },
      defaults: ["git"],
    },
  });
  const projectConfigPath = await seedProjectConfig(root, { domains: { active: ["git"] } });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ pi: { extensions: ["./index.ts"] } }),
    "utf8",
  );
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  return { root: realRoot, agentDir, fake, projectConfigPath };
}

function commandOf(fake: ReturnType<typeof createFakePi>) {
  return fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  };
}

function moveTo(selector: DomainSelector, name: string): void {
  for (let step = 0; step < selector.items.length; step += 1) {
    if (selector.items[selector.cursor]?.name === name) return;
    selector.handleInput("down");
  }
  throw new Error(`Domain ${name} was not rendered`);
}

describe("/dual-mem domains", () => {
  it("persists the selection, refreshes injected Active domains, and leaves project config untouched", async () => {
    const { root, fake, projectConfigPath } = await setup();
    const projectBefore = await readFile(projectConfigPath, "utf8");

    const initialEvent = createBeforeAgentStartEvent();
    await fake.emit(
      "before_agent_start",
      initialEvent,
      createFakeContext({ cwd: root, sessionId: "session-before" }),
    );
    const initialLines = (
      initialEvent.systemPromptOptions.sections["dual-mem-domains"] ?? ""
    ).split("\n");
    expect(initialLines).toContain("- git — Git conventions");
    expect(initialLines).toContain("- pi-plugin — Building pi extensions and plugins");
    expect(initialLines).not.toContain("- typescript — TypeScript conventions");

    const ctx = createFakeContext({ cwd: root, sessionId: "session-pick" });
    const pending = commandOf(fake).handler("domains", ctx as unknown as ExtensionCommandContext);
    const selector = ctx.testUi.customComponents.at(-1);
    expect(selector).toBeInstanceOf(DomainSelector);
    const component = selector as DomainSelector;
    const names = component.items.map((item) => item.name);
    expect(names[0]).toBe("git");
    expect(names.at(-1)).toBe("pi-plugin");
    expect(names).toContain("typescript");
    expect(component.items.find((item) => item.name === "pi-plugin")?.detected).toBe(true);
    expect(component.items.find((item) => item.name === "pi-plugin")?.selected).toBe(true);

    component.handleInput(" ");
    moveTo(component, "typescript");
    component.handleInput(" ");
    moveTo(component, "pi-plugin");
    component.handleInput(" ");
    component.handleInput("enter");
    await pending;

    const sessionEntry = fake.entries.find(
      (entry) => entry.customType === "pi-dual-mem:session-domains",
    );
    expect(sessionEntry).toMatchObject({
      customType: "pi-dual-mem:session-domains",
      data: { sessionId: "session-pick", domains: ["typescript", "pi-plugin"] },
    });
    expect(
      fake.entries.filter((entry) => entry.customType === "pi-dual-mem:snapshot"),
    ).toHaveLength(2);
    expect(ctx.testUi.notifications.at(-1)?.message).toBe(
      "Session domains updated: typescript, pi-plugin. It takes effect in the next turn.",
    );

    const nextEvent = createBeforeAgentStartEvent();
    await fake.emit(
      "before_agent_start",
      nextEvent,
      createFakeContext({ cwd: root, sessionId: "session-pick" }),
    );
    const domains = nextEvent.systemPromptOptions.sections["dual-mem-domains"] ?? "";
    const lines = domains.split("\n");
    expect(domains).toContain("Active domains:");
    expect(lines).toContain("- typescript — TypeScript conventions");
    expect(lines).toContain("- pi-plugin — Building pi extensions and plugins");
    expect(lines).not.toContain("- git — Git conventions");
    expect(await readFile(projectConfigPath, "utf8")).toBe(projectBefore);
  });

  it("replays the session entry on resume and falls back to project defaults in a new session", async () => {
    const { root, agentDir, fake } = await setup();
    const ctx = createFakeContext({ cwd: root, sessionId: "session-resume" });
    const pending = commandOf(fake).handler("domains", ctx as unknown as ExtensionCommandContext);
    const component = ctx.testUi.customComponents.at(-1) as DomainSelector;
    component.handleInput(" ");
    moveTo(component, "typescript");
    component.handleInput(" ");
    component.handleInput("enter");
    await pending;
    const sessionEntry = fake.entries.find(
      (entry) => entry.customType === "pi-dual-mem:session-domains",
    );
    expect(sessionEntry?.data).toMatchObject({
      sessionId: "session-resume",
      domains: ["typescript", "pi-plugin"],
    });

    const resumeFake = createFakePi();
    piDualMemExtension(resumeFake.api, { agentDir, cwd: root });
    const resumeCtx = createFakeContext({
      cwd: root,
      sessionId: "session-resume",
      branch: [
        {
          type: "custom",
          customType: "pi-dual-mem:session-domains",
          data: sessionEntry?.data,
        },
      ],
    });
    await resumeFake.emit("session_start", {}, resumeCtx);
    const resumeEvent = createBeforeAgentStartEvent();
    await resumeFake.emit("before_agent_start", resumeEvent, resumeCtx);
    const resumeLines = (resumeEvent.systemPromptOptions.sections["dual-mem-domains"] ?? "").split(
      "\n",
    );
    expect(resumeLines).toContain("- typescript — TypeScript conventions");
    expect(resumeLines).not.toContain("- git — Git conventions");

    const freshFake = createFakePi();
    piDualMemExtension(freshFake.api, { agentDir, cwd: root });
    const freshCtx = createFakeContext({ cwd: root, sessionId: "session-fresh" });
    await freshFake.emit("session_start", {}, freshCtx);
    const freshEvent = createBeforeAgentStartEvent();
    await freshFake.emit("before_agent_start", freshEvent, freshCtx);
    const freshLines = (freshEvent.systemPromptOptions.sections["dual-mem-domains"] ?? "").split(
      "\n",
    );
    expect(freshLines).toContain("- git — Git conventions");
    expect(freshLines).not.toContain("- typescript — TypeScript conventions");
  });

  it("cancelling with Esc leaves no session entry and shows a cancellation notice", async () => {
    const { root, fake } = await setup();
    const ctx = createFakeContext({ cwd: root, sessionId: "session-cancel" });
    const pending = commandOf(fake).handler("domains", ctx as unknown as ExtensionCommandContext);
    const component = ctx.testUi.customComponents.at(-1) as DomainSelector;
    component.handleInput(" ");
    component.handleInput("escape");
    await pending;
    expect(fake.entries).toEqual([]);
    expect(ctx.testUi.notifications.at(-1)?.message).toBe(
      "Domain selection cancelled; no changes were made.",
    );
  });
});
