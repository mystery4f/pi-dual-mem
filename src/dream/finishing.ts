/**
 * Dream finishing tool: validate staged bundles, persist pending bundles,
 * directly apply the profile document bundle under auto and record the final report.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ToolExecutionResult } from "@earendil-works/pi-durable";
import type { BundleOperationInput, ProposalBundle } from "../bundle-store.js";
import { type BundleOperation, bundleSignature } from "../bundle-store.js";
import { DREAM_MAX_REPORT_CHARS } from "../dream-prompt.js";
import { profileTargetIssue } from "../entry-rules.js";
import { isProfileDocumentName } from "../library-descriptions.js";
import { checkProposalGroup, proposalServiceError } from "./proposal-checks.js";
import type { DreamToolRunState } from "./tool-state.js";
import {
  DreamToolboxGroup,
  isErrorBox,
  PROPOSAL_TOOL_OPTIONS,
  parseWorkModeComplaints,
  requireRawArg,
  textResult,
} from "./tool-support.js";

export class DreamFinishingTools extends DreamToolboxGroup {
  finishDream(
    state: DreamToolRunState,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionResult> {
    return this.execute(state, args, PROPOSAL_TOOL_OPTIONS, async () => {
      const run = state;
      const input = this.input;
      if (run.finished !== undefined) {
        return textResult(
          "Dream already finished in this run; the final report and staged bundles were already recorded.",
          true,
        );
      }
      const service = this.context.proposals;
      if (service === undefined) return proposalServiceError();
      const profilePolicy = service.profileWritePolicy ?? "auto";
      const reportArg = requireRawArg(args.report, "report");
      if (isErrorBox(reportArg)) return textResult(reportArg.error, true);
      const report = reportArg.trim();
      if (report === "") return textResult("report must be non-empty.", true);
      if (report.length > DREAM_MAX_REPORT_CHARS) {
        return textResult(`report must be <=${DREAM_MAX_REPORT_CHARS} characters.`, true);
      }
      const complaintsArg = parseWorkModeComplaints(args.workModeComplaints);
      if (isErrorBox(complaintsArg)) return textResult(complaintsArg.error, true);
      const workModeComplaints = complaintsArg;
      const failures: string[] = [];
      const validated = new Map<string, readonly BundleOperation[]>();
      for (const key of run.groupOrder) {
        const group = run.groups.get(key);
        if (group === undefined) continue;
        const profileNames =
          input.libraries
            .find((library) => library.location === "profile")
            ?.entries.map((entry) => entry.name) ?? [];
        for (const operation of group.operations) {
          if (operation.action !== "upsert" || operation.scope !== "profile") continue;
          const profileError = profileTargetIssue(operation.name, profileNames);
          if (profileError !== undefined) {
            failures.push(`[E_INVALID] bundle "${key}": ${profileError}.`);
          }
        }
        const check = await checkProposalGroup(
          input,
          service,
          group,
          "report",
          run.documentationCache,
        );
        if (!check.ok) {
          failures.push(check.failure);
          continue;
        }
        validated.set(key, check.operations);
      }
      const seenSignatures = new Map<string, string>();
      for (const [key, operations] of validated) {
        for (const [otherKey, otherOperations] of validated) {
          if (otherKey === key) continue;
          const signature = bundleSignature(
            input.projectKey,
            run.groups.get(key)?.summary ?? "",
            operations,
          );
          const otherSignature = bundleSignature(
            input.projectKey,
            run.groups.get(otherKey)?.summary ?? "",
            otherOperations,
          );
          if (signature !== otherSignature) continue;
          const pairKey = key < otherKey ? `${key}|${otherKey}` : `${otherKey}|${key}`;
          if (seenSignatures.has(pairKey)) continue;
          seenSignatures.set(pairKey, signature);
          failures.push(
            `[E_STALE] bundle "${key}": it matches another staged bundle "${otherKey}" in this run (signature ${signature}); merge or withdraw one of them before finishing.`,
          );
        }
      }
      if (failures.length > 0) {
        return textResult(
          `Cannot finish dream: proposal validation failed; no new bundles were saved.\n${failures.join("\n")}`,
          true,
        );
      }
      const bundles: ProposalBundle[] = [];
      const appliedDirect: Array<{ summary: string; operationCount: number }> = [];
      for (const key of [...run.groupOrder]) {
        const group = run.groups.get(key);
        if (group === undefined) continue;
        if (
          profilePolicy !== "confirm" &&
          isProfileDocumentAutoApplyBundle(group.operations) &&
          service.apply !== undefined
        ) {
          const applied = await service.apply(
            {
              summary: group.summary,
              ...(group.reason === undefined ? {} : { reason: group.reason }),
              operations: group.operations,
            },
            validated.get(key),
          );
          if (!applied.ok) {
            return textResult(
              `Could not apply profile document bundle "${key}" [${applied.code}]: ${applied.message}`,
              true,
            );
          }
          appliedDirect.push({ summary: group.summary, operationCount: group.operations.length });
          continue;
        }
        const saved = await service.create(
          {
            summary: group.summary,
            ...(group.reason === undefined ? {} : { reason: group.reason }),
            operations: group.operations,
          },
          validated.get(key),
        );
        if (!saved.ok) {
          const partial =
            bundles.length === 0
              ? ""
              : ` ${bundles.length} earlier bundle(s) were already saved as pending: ${bundles.map((bundle) => bundle.id).join(", ")}.`;
          return textResult(
            `Could not save pending bundle "${key}" [${saved.code}]: ${saved.message}${partial}`,
            true,
          );
        }
        bundles.push(saved.value);
      }
      run.groups.clear();
      run.groupOrder.splice(0, run.groupOrder.length);
      run.finished = { report, bundles, workModeComplaints };
      const bundleLines =
        bundles.length === 0 && appliedDirect.length === 0
          ? ["No proposal bundles were staged."]
          : bundles.map(
              (bundle) =>
                `- ${bundle.id}: ${bundle.summary} (${bundle.operations.length} operation(s))`,
            );
      const appliedLines = appliedDirect.map(
        (entry) => `- ${entry.summary} (${entry.operationCount} operation(s))`,
      );
      const closingLine =
        appliedDirect.length === 0
          ? "These bundles stay pending until the user confirms them; nothing was applied."
          : bundles.length === 0
            ? "The profile document bundle was applied directly; nothing is waiting for review."
            : "The profile document bundle was applied directly; the other bundles stay pending until the user confirms them.";
      return textResult(
        [
          `Dream finished. Final report recorded (${report.length} characters).`,
          ...(workModeComplaints.length === 0
            ? []
            : [`Work-mode complaints recorded (${workModeComplaints.length}).`]),
          `Pending proposal bundles (${bundles.length}):`,
          ...bundleLines,
          ...(appliedDirect.length === 0
            ? []
            : ["Applied directly (profile document):", ...appliedLines]),
          closingLine,
        ].join("\n"),
        false,
        { terminate: true },
      );
    });
  }
}

/** A profile-only bundle whose single upsert is the persona document applies directly under writePolicy.profile=auto (ADR-0070, narrowed by ADR-0105). */
function isProfileDocumentAutoApplyBundle(operations: readonly BundleOperationInput[]): boolean {
  if (operations.length === 0) return false;
  let upserts = 0;
  for (const operation of operations) {
    if (operation.action !== "upsert" && operation.action !== "delete") return false;
    if (operation.scope !== "profile") return false;
    if (operation.action === "upsert") {
      upserts += 1;
      if (!isProfileDocumentName(operation.name)) return false;
    }
  }
  return upserts === 1;
}
