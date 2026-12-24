/**
 * Pending-only proposal tools: stage upserts, merges, moves, deletes, domain
 * changes and withdrawals through the shared staging protocol.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ToolExecutionResult } from "@earendil-works/pi-durable";
import type { BundleOperationInput } from "../bundle-store.js";
import { DREAM_PROPOSAL_TOOL_NAMES, DREAM_TOOL_NAMES } from "../dream-prompt.js";
import type { DreamProposalService } from "../dream-proposals.js";
import {
  documentedProposalFailure,
  findProposalBundleConflict,
  proposalBundleConflictReason,
  proposalServiceError,
} from "./proposal-checks.js";
import {
  createDomainOperation,
  deleteOperation,
  type ProposalRequestPayload,
  ProposalRequestReader,
  ProposalRequestRefusal,
  type ProposalRequestSpec,
  updateDomainOperation,
  upsertOperation,
} from "./proposal-request.js";
import type { DreamToolRunState, StagedProposalGroup } from "./tool-state.js";
import {
  DreamToolboxGroup,
  isErrorBox,
  optionalBundleArg,
  optionalReasonArg,
  optionalSummaryArg,
  PROPOSAL_TOOL_OPTIONS,
  type TextToolResult,
  textResult,
} from "./tool-support.js";

export class DreamProposalTools extends DreamToolboxGroup {
  private async stageProposal(
    state: DreamToolRunState,
    args: Record<string, unknown>,
    operations: readonly BundleOperationInput[],
    fallbackSummary: string,
    reason: string | undefined,
  ): Promise<string | TextToolResult> {
    const run = state;
    const input = this.input;
    const service = this.context.proposals;
    if (service === undefined) return proposalServiceError();
    const bundleArg = optionalBundleArg(args.bundle);
    if (isErrorBox(bundleArg)) return textResult(bundleArg.error, true);
    const summaryArg = optionalSummaryArg(args.summary);
    if (isErrorBox(summaryArg)) return textResult(summaryArg.error, true);

    let key = bundleArg;
    if (key === undefined) {
      do {
        key = `proposal-${run.nextGroupNumber}`;
        run.nextGroupNumber += 1;
      } while (run.groups.has(key));
    }
    let group = run.groups.get(key);
    const created = group === undefined;
    let previousSummary: string | undefined;
    let previousReason: string | undefined;
    if (group === undefined) {
      group = {
        key,
        summary: summaryArg ?? fallbackSummary,
        ...(reason === undefined ? {} : { reason }),
        operations: [],
      };
      run.groups.set(key, group);
      run.groupOrder.push(key);
    } else {
      previousSummary = group.summary;
      previousReason = group.reason;
      if (summaryArg !== undefined) group.summary = summaryArg;
      if (group.reason === undefined && reason !== undefined) group.reason = reason;
    }

    for (const operation of operations) group.operations.push(operation);
    const revert = (): void => {
      revertStagedGroup(run, group, created, operations.length, previousSummary, previousReason);
    };
    let validation: Awaited<ReturnType<DreamProposalService["validate"]>>;
    try {
      validation = await service.validate({
        summary: group.summary,
        ...(group.reason === undefined ? {} : { reason: group.reason }),
        operations: group.operations,
      });
    } catch (error) {
      revert();
      return textResult(
        `Proposal refused [E_MEMORY_UNAVAILABLE] in bundle "${group.key}": ${error instanceof Error ? error.message : String(error)}. Nothing was staged.`,
        true,
      );
    }
    if (!validation.ok) {
      revert();
      return textResult(
        `Proposal refused [${validation.code}] in bundle "${group.key}": ${validation.message}${validation.message.includes("Nothing was") ? "" : " Nothing was staged."}`,
        true,
      );
    }
    const documentedFailure = await documentedProposalFailure(input, validation.value.operations, {
      mode: "stage",
      key: group.key,
    });
    if (documentedFailure !== undefined) {
      revert();
      return textResult(documentedFailure, true);
    }
    const conflict = findProposalBundleConflict(input, group.summary, validation.value.operations);
    if (conflict !== undefined) {
      revert();
      return textResult(
        `Proposal refused [E_STALE] in bundle "${group.key}": ${proposalBundleConflictReason(conflict)}. Nothing was staged.`,
        true,
      );
    }
    return [
      `Staged ${operations.length} operation(s) in bundle "${group.key}" (${group.operations.length} total).`,
      `Summary: ${group.summary}`,
      `Preflight validation passed. Call ${DREAM_PROPOSAL_TOOL_NAMES.validateProposal} to review or ${DREAM_PROPOSAL_TOOL_NAMES.finishDream} to persist all staged bundles as pending.`,
    ].join("\n");
  }

  private async stageProposalRequest(
    state: DreamToolRunState,
    args: Record<string, unknown>,
    spec: ProposalRequestSpec,
  ): Promise<string | TextToolResult> {
    if (state.finished !== undefined) {
      return textResult(
        "Dream already finished in this run; no more proposals can be staged.",
        true,
      );
    }
    let request: ProposalRequestPayload;
    try {
      request = spec(new ProposalRequestReader(args, this.input));
    } catch (error) {
      if (error instanceof ProposalRequestRefusal) return textResult(error.message, true);
      throw error;
    }
    return this.stageProposal(state, args, request.operations, request.summary, request.reason);
  }

  proposeUpsert(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, PROPOSAL_TOOL_OPTIONS, () =>
      this.stageProposalRequest(state, args, (request) => {
        const scope = request.scope("scope", "domain");
        const category = request.category();
        const name = request.name();
        const description = request.description();
        const content = request.content();
        const reason = request.reason();
        return {
          operations: [upsertOperation(scope, { category, name, description, content, reason })],
          summary: `Upsert ${scope.location}:${name}`,
          reason,
        };
      }),
    );
  }

  proposeDelete(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, PROPOSAL_TOOL_OPTIONS, () =>
      this.stageProposalRequest(state, args, (request) => {
        const scope = request.scope("scope", "domain");
        const name = request.name();
        const reason = request.reason();
        return {
          operations: [deleteOperation(scope, name, reason)],
          summary: `Delete ${scope.location}:${name}`,
          reason,
        };
      }),
    );
  }

  proposeMerge(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, PROPOSAL_TOOL_OPTIONS, () =>
      this.stageProposalRequest(state, args, (request) => {
        const scope = request.scope("scope", "domain");
        const category = request.category();
        const name = request.name();
        const description = request.description();
        const content = request.content();
        const removeArg = request.args.remove;
        if (!Array.isArray(removeArg)) {
          throw request.refuse(
            "E_INVALID",
            "remove must be a non-empty array of entry names to delete after the merge.",
          );
        }
        const remove: string[] = [];
        for (const raw of removeArg) {
          if (typeof raw !== "string") {
            throw request.refuse(
              "E_INVALID",
              "remove must be a non-empty array of entry names to delete after the merge.",
            );
          }
          const trimmed = raw.trim();
          if (trimmed === "") continue;
          if (trimmed === name) {
            throw request.refuse(
              "E_INVALID",
              `remove must not include the merged entry name "${name}".`,
            );
          }
          if (!remove.includes(trimmed)) remove.push(trimmed);
        }
        if (remove.length === 0) {
          throw request.refuse(
            "E_INVALID",
            "remove must name at least one entry to delete after the merge.",
          );
        }
        const reason = request.reason();
        return {
          operations: [
            upsertOperation(scope, { category, name, description, content, reason }),
            ...remove.map((removed) => deleteOperation(scope, removed, reason)),
          ],
          summary: `Merge ${remove.join(", ")} into ${name}`,
          reason,
        };
      }),
    );
  }

  proposeMove(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, PROPOSAL_TOOL_OPTIONS, () =>
      this.stageProposalRequest(state, args, (request) => {
        const fromScope = request.scope("fromScope", "fromDomain");
        const toScope = request.scope("toScope", "toDomain");
        const name = request.name();
        const reason = request.reason();
        const sourceLibrary = request.input.libraries.find(
          (library) => library.location === fromScope.location,
        );
        if (sourceLibrary === undefined) {
          throw request.refuse(
            "E_INVALID",
            `move source location "${fromScope.location}" is not accessible in this round (only active libraries are readable). Check ${DREAM_TOOL_NAMES.listDomains} and ${DREAM_TOOL_NAMES.projectContext}.`,
          );
        }
        const source = sourceLibrary.entries.find((entry) => entry.name === name);
        if (source === undefined) {
          const available = sourceLibrary.entries.slice(0, 10).map((entry) => entry.name);
          throw request.refuse(
            "E_CONFLICT",
            `move source entry "${name}" was not found in ${fromScope.location}.${available.length === 0 ? " The library is empty." : ` Existing entries: ${available.join(", ")}${sourceLibrary.entries.length > available.length ? ", ..." : ""}.`}`,
          );
        }
        let category = source.category;
        if (request.args.category !== undefined && request.args.category !== null) {
          category = request.category();
        }
        let description = source.description;
        if (request.args.description !== undefined && request.args.description !== null) {
          description = request.description();
        }
        let content = source.body;
        if (request.args.content !== undefined && request.args.content !== null) {
          content = request.content();
        }
        return {
          operations: [
            deleteOperation(fromScope, name, reason),
            upsertOperation(toScope, { category, name, description, content, reason }),
          ],
          summary: `Move ${name} from ${fromScope.location} to ${toScope.location}`,
          reason,
        };
      }),
    );
  }

  proposeCreateDomain(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, PROPOSAL_TOOL_OPTIONS, () =>
      this.stageProposalRequest(state, args, (request) => {
        const name = request.name();
        const description = request.description();
        const reason = request.reason();
        return {
          operations: [createDomainOperation(name, description, reason)],
          summary: `Create shared domain ${name}`,
          reason,
        };
      }),
    );
  }

  proposeUpdateDomain(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, PROPOSAL_TOOL_OPTIONS, () =>
      this.stageProposalRequest(state, args, (request) => {
        const name = request.name();
        const description = request.description();
        const reason = request.reason();
        return {
          operations: [updateDomainOperation(name, description, reason)],
          summary: `Update shared domain ${name}`,
          reason,
        };
      }),
    );
  }

  withdrawProposal(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, PROPOSAL_TOOL_OPTIONS, async () => {
      const run = state;
      if (run.finished !== undefined) {
        return textResult(
          "Dream already finished in this run; no staged bundles remain to withdraw.",
          true,
        );
      }
      const bundleArg = optionalBundleArg(args.bundle);
      if (isErrorBox(bundleArg)) return textResult(bundleArg.error, true);
      let idArg: string | undefined;
      if (args.id !== undefined && args.id !== null) {
        if (typeof args.id !== "string") {
          return textResult("id must be a string when present.", true);
        }
        const trimmed = args.id.trim();
        if (trimmed === "") return textResult("id must be non-empty when provided.", true);
        idArg = trimmed;
      }
      if ((bundleArg === undefined) === (idArg === undefined)) {
        return textResult(
          "Withdrawal requires exactly one of bundle (a staged bundle name) or id (a persisted pending bundle id).",
          true,
        );
      }
      const reasonArg = optionalReasonArg(args.reason, "withdrawal");
      if (isErrorBox(reasonArg)) return textResult(reasonArg.error, true);
      if (bundleArg !== undefined) {
        const group = run.groups.get(bundleArg);
        if (group === undefined) {
          return textResult(
            `No staged bundle named "${bundleArg}". Staged bundles: ${run.groupOrder.length === 0 ? "(none)" : run.groupOrder.join(", ")}. Use id=<pending bundle id> to withdraw a persisted pending bundle.`,
            true,
          );
        }
        run.groups.delete(bundleArg);
        const index = run.groupOrder.indexOf(bundleArg);
        if (index >= 0) run.groupOrder.splice(index, 1);
        return textResult(
          `Withdrew staged proposal bundle "${bundleArg}" (${group.operations.length} operation(s)); nothing was staged or saved.`,
        );
      }
      const service = this.context.proposals;
      if (service === undefined) return proposalServiceError();
      const withdrawn = await service.withdraw(
        idArg as string,
        reasonArg === undefined ? undefined : { reason: reasonArg },
      );
      if (!withdrawn.ok) {
        return textResult(`Withdraw refused [${withdrawn.code}]: ${withdrawn.message}`, true);
      }
      return textResult(
        `Withdrew pending proposal bundle "${withdrawn.value.id}" (${withdrawn.value.operations.length} operation(s)); it is no longer pending and nothing was applied.`,
      );
    });
  }
}

function revertStagedGroup(
  run: DreamToolRunState,
  group: StagedProposalGroup,
  created: boolean,
  operationCount: number,
  previousSummary: string | undefined,
  previousReason: string | undefined,
): void {
  if (created) {
    run.groups.delete(group.key);
    const index = run.groupOrder.indexOf(group.key);
    if (index >= 0) run.groupOrder.splice(index, 1);
    return;
  }
  group.operations.splice(group.operations.length - operationCount, operationCount);
  if (previousSummary !== undefined) group.summary = previousSummary;
  if (previousReason === undefined) delete group.reason;
  else group.reason = previousReason;
}
