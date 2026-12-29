/**
 * Options passed to the `/dual-mem` command registration and its handlers.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { CaptureStore } from "../capture-store.js";
import type { ChangeLog } from "../changes.js";
import type { DualMemConfig } from "../config.js";
import type { DomainLayout } from "../domain-store.js";
import type { DomainStores } from "../domain-stores.js";
import type { DreamCoordinatorStore } from "../dream-coordinator.js";
import type { NightlyScheduleStore } from "../dream-nightly.js";
import type { SessionEndDreamStateStore } from "../dream-session-end.js";
import type { DreamManualRequestStore, DreamProjectStateStore } from "../dream-state.js";
import type { PendingWrites } from "../pending.js";
import type { PendingReview } from "../pending-review.js";
import type { ProvenanceStore } from "../provenance.js";
import type { QuarantineStore } from "../quarantine.js";
import type { ReviewStore } from "../review-store.js";
import type { SnapshotService } from "../snapshot.js";
import type { UsageStore } from "../usage.js";
import type { WorkModeFeedbackStore } from "../work-mode-feedback.js";

export interface MemoryCommandOptions {
  readonly domainStores: DomainStores;
  readonly layout?: DomainLayout;
  readonly snapshots: SnapshotService;
  readonly usage?: UsageStore;
  readonly provenance?: ProvenanceStore;
  readonly quarantine?: QuarantineStore;
  readonly changeLog?: ChangeLog;
  readonly pendingWrites?: PendingWrites;
  readonly reviewStore?: ReviewStore;
  /** The pending review module: items, summary, metadata and actions. */
  readonly pendingReview?: PendingReview;
  readonly onChanged?: (ctx: ExtensionCommandContext) => Promise<void>;
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => DualMemConfig;
  /** Read-only config load for `/dual-mem doctor` (no apply/debug side effects). */
  readonly loadDoctorConfig?: (cwd: string) => DualMemConfig;
  /** The user config file `/dual-mem domain new|update` and `/dual-mem config-fill` write to. */
  readonly userConfigPath?: string;
  /** Apply a session-level domain selection and refresh the live layout. */
  readonly onSessionDomainsChanged?: (
    domains: readonly string[],
    ctx: ExtensionCommandContext,
  ) => Promise<void> | void;
  /** Run one heavy manual nightly dream cycle; undefined disables the subcommand. */
  readonly dream?: (
    ctx: ExtensionCommandContext,
    runOptions?: { readonly request?: string; readonly mode?: "full" | "light" },
  ) => Promise<void>;
  /** Steer a live dream run; "steered" admitted, "idle" the run ended, undefined no live run here. */
  readonly dreamSay?: (
    ctx: ExtensionCommandContext,
    text: string,
  ) => Promise<"steered" | "idle" | undefined>;
  /** Retry the last failed dream; undefined disables the subcommand. */
  readonly dreamRetry?: (ctx: ExtensionCommandContext) => Promise<void>;
  /** Reset this project's dream conversation, refusing while a dream run is active. */
  readonly dreamReset?: (ctx: ExtensionCommandContext) => Promise<void>;
  /** True while a dream run is in flight; dream-view uses it for its live label. */
  readonly isDreamRunning?: () => boolean;
  /** Clock and heartbeat TTL used when projecting shared dream state. */
  readonly now?: () => Date;
  readonly dreamStateTtlMs?: number;
  /** How often the open dream-view panel re-reads the selected project (ms). */
  readonly dreamViewRefreshMs?: number;
  /** How often the open pending review panel refreshes while visible (ms). */
  readonly pendingRefreshMs?: number;
  /** Optional capture/provisional counters shown by `/dual-mem status`. */
  readonly captureStatus?: (ctx: ExtensionCommandContext) => Promise<
    | {
        readonly active: number;
        readonly outsideWindow: number;
        readonly refused: number;
      }
    | undefined
  >;
  /** Stores inspected by the read-only doctor health check. */
  readonly captureStore?: CaptureStore;
  readonly coordinatorStore?: DreamCoordinatorStore;
  readonly projectStateStore?: DreamProjectStateStore;
  readonly manualRequestStore?: DreamManualRequestStore;
  readonly scheduleStore?: NightlyScheduleStore;
  readonly sessionEndStore?: SessionEndDreamStateStore;
  /** Cross-project work-mode feedback ledger read by `/dual-mem feedback`. */
  readonly feedbackStore?: WorkModeFeedbackStore;
}

/** Default refresh interval of the open dream-view panel (ms). */
export const DEFAULT_DREAM_VIEW_REFRESH_MS = 1_000;

/** Default live refresh interval of the open pending review panel (ms). */
export const DEFAULT_PENDING_REFRESH_MS = 1_000;
