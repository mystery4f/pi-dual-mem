/**
 * Read-only refresh poll for the open dream-view panel: re-reads the selected
 * project on an interval so a running dream's progress and new entries appear
 * without closing the overlay. One read runs at a time, and the interval is
 * cleared as soon as the caller stops it (leaving detail view or closing).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
export interface DetailRefresherOptions {
  /** Poll interval in ms; a non-positive value disables polling. */
  readonly intervalMs: number;
  /** Whether a poll should run now (panel still open and in detail view). */
  readonly isActive: () => boolean;
  /** One read-only load; overlaps are skipped while it runs. */
  readonly load: () => Promise<void>;
  /** Timers are unref'd so the poll never keeps the process alive on its own. */
  readonly unref?: boolean;
}

export interface DetailRefresher {
  stop(): void;
}

export function startDetailRefresher(options: DetailRefresherOptions): DetailRefresher {
  if (options.intervalMs <= 0) return { stop: () => undefined };
  let inFlight = false;
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped || inFlight || !options.isActive()) return;
    inFlight = true;
    void options
      .load()
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
      });
  }, options.intervalMs);
  if (options.unref === true) (timer as { unref?: () => void }).unref?.();
  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
    },
  };
}
