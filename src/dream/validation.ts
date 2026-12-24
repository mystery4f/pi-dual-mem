/**
 * Proposal validation tool: dry-run validate staged bundles and report
 * normalized operation order or refusal failures.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ToolExecutionResult } from "@earendil-works/pi-durable";
import type { BundleOperation } from "../bundle-store.js";
import { DREAM_PROPOSAL_TOOL_NAMES } from "../dream-prompt.js";
import {
  documentedProposalFailure,
  findProposalBundleConflict,
  proposalBundleConflictReason,
  proposalServiceError,
} from "./proposal-checks.js";
import type { DreamToolRunState } from "./tool-state.js";
import {
  DreamToolboxGroup,
  isErrorBox,
  optionalBundleArg,
  PROPOSAL_TOOL_OPTIONS,
  textResult,
} from "./tool-support.js";

export class DreamValidationTools extends DreamToolboxGroup {
  validateProposal(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, PROPOSAL_TOOL_OPTIONS, async () => {
      const run = state;
      const input = this.input;
      const service = this.context.proposals;
      if (service === undefined) return proposalServiceError();
      if (run.finished !== undefined) {
        return textResult(
          "Dream already finished in this run; validation is no longer needed.",
          true,
        );
      }
      if (run.groupOrder.length === 0) {
        return textResult(
          `No proposals are staged. Stage one with ${DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert} or another proposal tool, or call ${DREAM_PROPOSAL_TOOL_NAMES.finishDream} with a report for a report-only dream.`,
          true,
        );
      }
      const bundleArg = optionalBundleArg(args.bundle);
      if (isErrorBox(bundleArg)) return textResult(bundleArg.error, true);
      let keys = [...run.groupOrder];
      if (bundleArg !== undefined) {
        if (!run.groups.has(bundleArg)) {
          return textResult(
            `No staged bundle named "${bundleArg}". Staged bundles: ${run.groupOrder.join(", ")}.`,
            true,
          );
        }
        keys = [bundleArg];
      }
      const failures: string[] = [];
      const successes: string[] = [];
      for (const key of keys) {
        const group = run.groups.get(key);
        if (group === undefined) continue;
        const validation = await service.validate({
          summary: group.summary,
          ...(group.reason === undefined ? {} : { reason: group.reason }),
          operations: group.operations,
        });
        if (!validation.ok) {
          failures.push(`[${validation.code}] bundle "${key}": ${validation.message}`);
          continue;
        }
        const documentedFailure = await documentedProposalFailure(
          input,
          validation.value.operations,
          {
            mode: "report",
            key,
          },
        );
        if (documentedFailure !== undefined) {
          failures.push(documentedFailure);
          continue;
        }
        const conflict = findProposalBundleConflict(
          input,
          group.summary,
          validation.value.operations,
        );
        if (conflict !== undefined) {
          failures.push(`[E_STALE] bundle "${key}": ${proposalBundleConflictReason(conflict)}.`);
          continue;
        }
        successes.push(
          `bundle "${key}" (${validation.value.operations.length} operation(s)): ${group.summary}`,
        );
        for (const [index, operation] of validation.value.operations.entries()) {
          successes.push(`  ${describeBundleOperation(operation, index)}`);
        }
      }
      if (failures.length > 0) {
        return textResult(`Proposal validation failed:\n${failures.join("\n")}`, true);
      }
      return textResult(
        [`Proposal validation passed for ${keys.length} bundle(s):`, ...successes].join("\n"),
      );
    });
  }
}

export function describeBundleOperation(operation: BundleOperation, index: number): string {
  const label = `#${index + 1}`;
  if (operation.action === "create_domain" || operation.action === "update_domain") {
    return `${label} ${operation.action} "${operation.name}"`;
  }
  const location =
    operation.scope === "global" || operation.scope === "profile"
      ? operation.scope
      : (operation.domain ?? "self");
  if (operation.action === "upsert") {
    return `${label} upsert ${location}:${operation.name} [${operation.category}]`;
  }
  return `${label} delete ${location}:${operation.name}`;
}
