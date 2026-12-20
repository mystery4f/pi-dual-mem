/**
 * Test helper that drives the interactive pending review panel the same way a
 * user confirms or rejects the focused item.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { expect, vi } from "vitest";
import type { FakeContext, FakePi } from "./fake-pi.js";

interface PendingPanelHandle {
  readonly isFinished: boolean;
  readonly resultMessage: string | undefined;
  handleInput(data: string): void;
}

export interface PendingPanelOutcome {
  readonly ok: boolean;
  readonly message: string;
  readonly type: "info" | "error";
}

export async function resolvePendingViaPanel(
  fake: FakePi,
  ctx: FakeContext,
  action: "confirm" | "reject",
): Promise<PendingPanelOutcome> {
  const command = fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  };
  const start = ctx.testUi.customComponents.length;
  const running = command.handler("pending", ctx as unknown as ExtensionCommandContext);
  await vi.waitFor(() => expect(ctx.testUi.customComponents.length).toBeGreaterThan(start), {
    timeout: 5_000,
  });
  const panel = ctx.testUi.customComponents[start] as PendingPanelHandle;
  panel.handleInput(action === "confirm" ? "y" : "r");
  if (action === "reject") panel.handleInput("0");
  await vi.waitFor(() => expect(panel.resultMessage).toBeDefined(), { timeout: 5_000 });
  const ok = panel.isFinished;
  const message = panel.resultMessage ?? "";
  if (!panel.isFinished) panel.handleInput("\x1b");
  await running;
  return { ok, message, type: ok ? "info" : "error" };
}
