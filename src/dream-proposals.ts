/**
 * Proposal service the dream tools use to validate and persist pending
 * transactional proposal bundles without applying any memory or config change.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { BundleOperation, BundleProposalInput, ProposalBundle } from "./bundle-store.js";
import {
  applyBundleImmediately,
  type BundleTransactionOptions,
  createBundleProposal,
  validateBundleProposal,
  withdrawBundle,
} from "./bundle-transaction.js";
import type { WritePolicy } from "./config.js";
import { writePolicyFor } from "./policy.js";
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
  create(
    input: BundleProposalInput,
    preparedOperations?: readonly BundleOperation[],
  ): Promise<MemoryResult<ProposalBundle>>;
  withdraw(id: string, options?: { readonly reason?: string }): Promise<MemoryResult<ReviewItem>>;
  /** Apply immediately without staging for review; reserved for the profile document (ADR-0070). */
  apply?(
    input: BundleProposalInput,
    preparedOperations?: readonly BundleOperation[],
  ): Promise<MemoryResult<ProposalBundle>>;
  /** Effective write policy for the profile library; confirm keeps a profile document bundle pending. */
  readonly profileWritePolicy?: WritePolicy;
}

export function createBundleDreamProposalService(
  options: BundleTransactionOptions,
): DreamProposalService {
  return {
    validate: (input) => validateBundleProposal(options, input),
    create: (input, prepared) => createBundleProposal(options, input, prepared),
    withdraw: (id, withdrawOptions) => withdrawBundle(options, id, withdrawOptions),
    apply: (input, prepared) => applyBundleImmediately(options, input, prepared),
    profileWritePolicy: writePolicyFor(options.writePolicy, "profile"),
  };
}
