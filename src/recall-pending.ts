/**
 * Read-only pending proposal collection re-export. The collector itself lives in
 * the pending review module so recall, injection, doctor and the module share one
 * implementation; this file keeps the read-only import path stable.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
export {
  RECALL_PENDING_DIR_CAP,
  type RecallPendingOperation,
  type RecallPendingProposal,
  type RecallPendingReadResult,
  readPendingSummary,
  readRecallPending,
} from "./pending-review.js";
