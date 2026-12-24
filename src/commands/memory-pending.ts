/**
 * Pending review overlay panel handler for `/dual-mem pending`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
  DEFAULT_CURATE_MAX_PENDING,
  DEFAULT_DESCRIPTION_CHAR_LIMIT,
  DEFAULT_ENTRY_BODY_CHAR_LIMIT,
} from "../config.js";
import { PendingPanel } from "../ui/pending-panel.js";
import { DEFAULT_PENDING_REFRESH_MS, type MemoryCommandOptions } from "./memory-options.js";

export async function showPendingPanel(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const pendingReview = options.pendingReview;
  if (pendingReview === undefined) {
    ctx.ui.notify("Pending review is unavailable.", "warning");
    return;
  }
  const currentConfig = options.ensureConfig?.();
  const maxPending = currentConfig?.curate?.maxPending ?? DEFAULT_CURATE_MAX_PENDING;
  const limits = {
    description: currentConfig?.descriptionCharLimit ?? DEFAULT_DESCRIPTION_CHAR_LIMIT,
    content: currentConfig?.entryBodyCharLimit ?? DEFAULT_ENTRY_BODY_CHAR_LIMIT,
  };
  await pendingReview.refresh(ctx);
  await ctx.ui.custom<void>(
    (tui, theme, keybindings, done) => {
      const render = (): void => {
        (tui as unknown as { requestRender?: () => void } | undefined)?.requestRender?.();
      };
      return new PendingPanel({
        theme,
        keybindings,
        pendingReview,
        overlay: true,
        getTerminalRows: () => {
          const rows = (tui as unknown as { terminal?: { rows?: number } } | undefined)?.terminal
            ?.rows;
          return typeof rows === "number" ? rows : undefined;
        },
        refresh: async () => {
          await pendingReview.refresh(ctx);
        },
        refreshIntervalMs: Math.max(
          0,
          Math.floor(options.pendingRefreshMs ?? DEFAULT_PENDING_REFRESH_MS),
        ),
        onChanged: async () => {
          await pendingReview.refresh(ctx).catch(() => undefined);
          await options.onChanged?.(ctx).catch(() => {});
          render();
        },
        requestRender: render,
        done: () => done(undefined),
        maxPending,
        limits,
      });
    },
    {
      overlay: true,
      overlayOptions: {
        width: "100%",
        margin: 1,
        maxHeight: "90%",
        anchor: "center",
      },
    },
  );
  const hasPending = pendingReview
    .listItems()
    .some((item) => item.state === "pending" || item.state === "quarantine");
  if (!hasPending) {
    ctx.ui.notify("No pending writes.", "info");
  }
}
