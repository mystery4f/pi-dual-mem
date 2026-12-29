/**
 * `/dual-mem dream-view` command parsing: optional full|light mode validation
 * and usage message before the panel opens.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  showDreamView: vi.fn(async () => {}),
}));

vi.mock("../../src/commands/memory-dream.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/commands/memory-dream.js")>();
  return { ...actual, showDreamView: mocks.showDreamView };
});

import { registerMemoryCommand } from "../../src/commands/memory.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

function setup() {
  const fake = createFakePi();
  registerMemoryCommand(fake.api, {
    ensureConfig: () =>
      ({ dataDir: "/tmp/unused", projectKey: "project", projectAliases: [] }) as never,
    domainStores: {} as never,
    snapshots: {} as never,
  });
  const ctx = createFakeContext({ cwd: "/tmp/project" });
  const command = fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionContext): Promise<void>;
  };
  return { ctx, command };
}

describe("dream-view command parsing", () => {
  beforeEach(() => {
    mocks.showDreamView.mockClear();
  });

  it("routes the optional mode to the dream view", async () => {
    const { ctx, command } = setup();
    await command.handler("dream-view", ctx as unknown as ExtensionContext);
    expect(mocks.showDreamView).toHaveBeenLastCalledWith(ctx, expect.any(Object), undefined);
    await command.handler("dream-view full", ctx as unknown as ExtensionContext);
    expect(mocks.showDreamView).toHaveBeenLastCalledWith(ctx, expect.any(Object), "full");
    await command.handler("dream-view light", ctx as unknown as ExtensionContext);
    expect(mocks.showDreamView).toHaveBeenLastCalledWith(ctx, expect.any(Object), "light");
    expect(mocks.showDreamView).toHaveBeenCalledTimes(3);
    expect(ctx.testUi.notifications).toEqual([]);
  });

  it("rejects unknown modes and extra arguments with the usage line", async () => {
    const { ctx, command } = setup();
    await command.handler("dream-view dark", ctx as unknown as ExtensionContext);
    await command.handler("dream-view light extra", ctx as unknown as ExtensionContext);
    expect(mocks.showDreamView).not.toHaveBeenCalled();
    expect(ctx.testUi.notifications.map((item) => item.message)).toEqual([
      "Usage: /dual-mem dream-view [full|light]",
      "Usage: /dual-mem dream-view [full|light]",
    ]);
  });
});
