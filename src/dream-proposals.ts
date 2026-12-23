/**
 * Proposal service the dream tools use to validate and persist pending
 * transactional proposal bundles without applying any memory or config change.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { BundleOperation, BundleProposalInput, ProposalBundle } from "./bundle-store.js";
import {
  type BundleTransactionOptions,
  createBundleProposal,
  validateBundleProposal,
  withdrawBundle,
} from "./bundle-transaction.js";
import type { ReviewItem } from "./review-store.js";
import type { MemoryResult } from "./store.js";

export interface DreamProposalValidation {
  readonly operations: readonly BundleOperation[];
}

/**
 * Narrow seam over the bundle transaction backend. Dream tools depend on this
 * interface so staging can be tested without touching the filesystem.
 */
export interface DreamProposalService {
  validate(input: BundleProposalInput): Promise<MemoryResult<DreamProposalValidation>>;
  create(input: BundleProposalInput): Promise<MemoryResult<ProposalBundle>>;
  withdraw(id: string, options?: { readonly reason?: string }): Promise<MemoryResult<ReviewItem>>;
}

export function createBundleDreamProposalService(
  options: BundleTransactionOptions,
): DreamProposalService {
  return {
    validate: (input) => validateBundleProposal(options, input),
    create: (input) => createBundleProposal(options, input),
    withdraw: (id, withdrawOptions) => withdrawBundle(options, id, withdrawOptions),
  };
}
