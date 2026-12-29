/**
 * Shared proposal checks: service availability, existing-bundle conflicts and
 * documented-content duplicates used by staging, validation and finishing.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import {
  type BundleOperation,
  type BundleOperationInput,
  bundleSignature,
} from "../bundle-store.js";
import { type DocumentationCache, findDocumentedDuplicate } from "../documentation-duplicates.js";
import { DREAM_PROPOSAL_TOOL_NAMES, DREAM_TOOL_NAMES } from "../dream-prompt.js";
import type { DreamProposalService } from "../dream-proposals.js";
import type { DreamRunInput } from "../dream-validation.js";
import type { RejectionFeedback } from "../review-store.js";
import { type TextToolResult, textResult } from "./tool-support.js";

export function proposalServiceError(): TextToolResult {
  return textResult(
    "Dream proposal tools are unavailable because the proposal backend is not configured for this run.",
    true,
  );
}

export function findProposalBundleConflict(
  input: DreamRunInput,
  summary: string,
  operations: readonly BundleOperationInput[],
):
  | {
      readonly id: string;
      readonly status: string;
      readonly signature: string;
      readonly kind: "bundle" | "rejection";
    }
  | undefined {
  const signature = bundleSignature(input.projectKey, summary, operations);
  for (const bundle of input.proposalBundles ?? []) {
    if (bundle.projectKey !== input.projectKey) continue;
    const existing = bundleSignature(bundle.projectKey, bundle.summary, bundle.operations);
    if (existing === signature) {
      return { id: bundle.id, status: bundle.status, signature, kind: "bundle" };
    }
  }
  for (const rejection of (input.recentRejections ?? []) as readonly RejectionFeedback[]) {
    if (rejection.signature !== signature) continue;
    return { id: rejection.id, status: rejection.outcome, signature, kind: "rejection" };
  }
  return undefined;
}

export function proposalBundleConflictReason(conflict: {
  readonly id: string;
  readonly status: string;
  readonly signature: string;
  readonly kind: "bundle" | "rejection";
}): string {
  const state =
    conflict.status === "refused"
      ? conflict.kind === "rejection"
        ? "was previously refused by policy"
        : "was previously refused"
      : conflict.status === "rejected"
        ? "was previously rejected by the user"
        : conflict.status === "withdrawn"
          ? "was previously withdrawn"
          : conflict.status === "applied"
            ? "was already applied"
            : "is already pending";
  return `it matches proposal "${conflict.id}" which ${state} (signature ${conflict.signature}); do not re-propose a rejected, refused or withdrawn proposal. Change the summary, operations, or their content, or inspect ${DREAM_TOOL_NAMES.listCandidates}`;
}

async function findDocumentedProposalDuplicate(
  projectRoot: string,
  operations: readonly BundleOperation[],
  agentDir?: string,
  cache?: DocumentationCache,
  light = false,
): Promise<string | undefined> {
  for (const [index, operation] of operations.entries()) {
    if (operation.action !== "upsert") continue;
    // Shared-domain entries distil cross-project knowledge that may have lived in
    // one project's ADR; a single project's doc must not block that refinement.
    if (operation.scope === "domain" && operation.domain !== undefined) continue;
    const duplicate = await findDocumentedDuplicate(projectRoot, {
      name: operation.name,
      ...(operation.description === undefined ? {} : { description: operation.description }),
      content: operation.content,
      ...(agentDir === undefined ? {} : { agentDir }),
      ...(cache === undefined ? {} : { cache }),
    });
    if (duplicate === undefined) continue;
    const removal = light
      ? `Remove the operation with ${DREAM_PROPOSAL_TOOL_NAMES.dropOperation} (staged bundles only).`
      : `Remove the proposal, or if it is already staged or pending, withdraw the whole bundle with ${DREAM_PROPOSAL_TOOL_NAMES.withdrawProposal}.`;
    return `Operation #${index + 1} duplicates documented content in ${duplicate.path}:${duplicate.line} (similarity ${duplicate.similarity.toFixed(2)}). Repository docs, user instruction files or the LLM wiki already state this fact; memory must not repeat documented content. ${removal}`;
  }
  return undefined;
}

export async function documentedProposalFailure(
  input: DreamRunInput,
  operations: readonly BundleOperation[],
  context: { readonly mode: "stage" | "report"; readonly key: string },
  cache?: DocumentationCache,
): Promise<string | undefined> {
  const documented = await findDocumentedProposalDuplicate(
    input.projectRoot,
    operations,
    input.agentDir,
    cache,
    input.mode === "light",
  );
  if (documented === undefined) return undefined;
  return context.mode === "stage"
    ? `Proposal refused [E_INVALID] in bundle "${context.key}": ${documented} Nothing was staged.`
    : `[E_INVALID] bundle "${context.key}": ${documented}`;
}

export interface ProposalGroupCheckRequest {
  readonly key: string;
  readonly summary: string;
  readonly reason?: string;
  readonly operations: readonly BundleOperationInput[];
}

export type ProposalGroupCheckResult =
  | { readonly ok: true; readonly operations: readonly BundleOperation[] }
  | { readonly ok: false; readonly code: string; readonly failure: string };

/**
 * The one proposal-check pipeline shared by staging, validation and finishing:
 * backend validation, documented-content duplicate scan and bundle conflicts.
 */
export async function checkProposalGroup(
  input: DreamRunInput,
  service: DreamProposalService,
  group: ProposalGroupCheckRequest,
  mode: "stage" | "report",
  cache?: DocumentationCache,
): Promise<ProposalGroupCheckResult> {
  const validation = await service.validate({
    summary: group.summary,
    ...(group.reason === undefined ? {} : { reason: group.reason }),
    operations: group.operations,
  });
  if (!validation.ok) {
    if (mode === "stage") {
      const suffix = validation.message.includes("Nothing was") ? "" : " Nothing was staged.";
      return {
        ok: false,
        code: validation.code,
        failure: `Proposal refused [${validation.code}] in bundle "${group.key}": ${validation.message}${suffix}`,
      };
    }
    return {
      ok: false,
      code: validation.code,
      failure: `[${validation.code}] bundle "${group.key}": ${validation.message}`,
    };
  }
  const documented = await documentedProposalFailure(
    input,
    validation.value.operations,
    {
      mode,
      key: group.key,
    },
    cache,
  );
  if (documented !== undefined) return { ok: false, code: "E_INVALID", failure: documented };
  const conflict = findProposalBundleConflict(input, group.summary, validation.value.operations);
  if (conflict !== undefined) {
    const reason = proposalBundleConflictReason(conflict);
    return {
      ok: false,
      code: "E_STALE",
      failure:
        mode === "stage"
          ? `Proposal refused [E_STALE] in bundle "${group.key}": ${reason}. Nothing was staged.`
          : `[E_STALE] bundle "${group.key}": ${reason}.`,
    };
  }
  return { ok: true, operations: validation.value.operations };
}
