/**
 * Status, usage reset, snapshot refresh and read-only audit handlers for `/dual-mem`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { indexCapacity } from "../capacity.js";
import {
  DEFAULT_CURATE_MAX_PENDING,
  DEFAULT_DESCRIPTION_CHAR_LIMIT,
  DEFAULT_INDEX_CHAR_LIMIT,
} from "../config.js";
import { renderEntryIndexBlock } from "../entry-store.js";
import { hostScopedPath } from "../host-file.js";
import { formatInjectionLine } from "../injection.js";
import { formatPendingBacklogWarningForCount, formatPendingSummary } from "../pending.js";
import { formatPendingReviewDetails } from "../pending-review.js";
import { provenanceCounts, provenanceLabel } from "../provenance.js";
import { usageKey } from "../usage.js";
import { countSnapshotEntries, estimateTokens, percentOf } from "./memory-format.js";
import { readLibraryReports } from "./memory-libraries.js";
import type { MemoryCommandOptions } from "./memory-options.js";

/** Read-only audit: list entries that look like docs, like history, or like duplicates. */
export async function audit(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const config = options.ensureConfig?.();
  const indexLimit = config?.indexCharLimit ?? DEFAULT_INDEX_CHAR_LIMIT;
  const reports = await readLibraryReports(ctx, options);
  const findings: string[] = [];
  const byName = new Map<string, string[]>();
  const now = Date.now();
  const sixMonths = 1000 * 60 * 60 * 24 * 182;
  for (const report of reports) {
    if (report.error !== undefined) {
      findings.push(`(${report.label} unavailable: ${report.error})`);
      continue;
    }
    if (report.indexUsage > indexLimit) {
      findings.push(
        `- [${report.location}] index is ${report.indexUsage - indexLimit} characters over the ${indexLimit}-character limit; merge or delete entries first`,
      );
    } else if (indexCapacity(report.indexUsage, indexLimit).level === "near") {
      findings.push(
        `- [${report.location}] index is near full (${report.indexUsage} / ${indexLimit} characters); consider merging or deleting entries`,
      );
    }
    for (const entry of report.entries) {
      const level = report.provenance?.[entry.name];
      const label = level === undefined ? "" : ` ${provenanceLabel(level)}`;
      const reasons: string[] = [];
      if (/docs[\\/](adr|scope)/.test(entry.body)) {
        reasons.push(
          "cites a docs/adr or docs/scope path; the document is the source, not the memory",
        );
      }
      if (entry.body.length > 2_000) {
        reasons.push(
          `body is ${entry.body.length} characters; long text belongs in a note or a document`,
        );
      }
      const modified = entry.modifiedAt ?? entry.createdAt;
      if (modified !== undefined) {
        const time = Date.parse(modified);
        if (!Number.isNaN(time) && now - time > sixMonths) {
          reasons.push(`last modified ${modified.slice(0, 10)}, older than six months`);
        }
      }
      const key = entry.name.toLowerCase().replace(/\s+/g, " ").trim();
      const siblings = byName.get(key) ?? [];
      siblings.push(`${report.location}: ${entry.name}${label}`);
      byName.set(key, siblings);
      if (reasons.length > 0) {
        findings.push(`- [${report.location}] ${entry.name}${label} — ${reasons.join("; ")}`);
      }
    }
  }
  for (const [, siblings] of byName) {
    const distinct = [...new Set(siblings)];
    if (distinct.length > 1) {
      findings.push(`- same name in several libraries: ${distinct.join(", ")}`);
    }
  }
  const lines = ["pi-dual-mem audit (read-only, nothing was changed)", ""];
  lines.push(
    ...(findings.length === 0
      ? ["No entries look like documentation, history or duplicates."]
      : findings),
  );
  ctx.ui.notify(lines.join("\n"), "info");
}

export async function resetUsageCounters(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  if (options.usage === undefined) {
    ctx.ui.notify("Usage counters are unavailable.", "warning");
    return;
  }
  try {
    await options.usage.reset();
    ctx.ui.notify(`Deleted usage counters: ${options.usage.path}`, "info");
  } catch (error) {
    ctx.ui.notify(
      `Could not reset usage counters: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
  }
}

export async function refreshSnapshot(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  await options.snapshots.refresh(ctx);
  ctx.ui.notify("Memory snapshot refreshed; it takes effect in the next turn.", "info");
}

export async function showStatus(
  ctx: ExtensionCommandContext,
  options: MemoryCommandOptions,
): Promise<void> {
  const config = options.ensureConfig?.();
  await options.pendingReview?.reconcile(ctx).catch(() => undefined);
  const indexLimit = config?.indexCharLimit ?? DEFAULT_INDEX_CHAR_LIMIT;
  const descriptionLimit = config?.descriptionCharLimit ?? DEFAULT_DESCRIPTION_CHAR_LIMIT;
  const detected = new Map(
    (config?.detectedDomains ?? []).map((domain) => [domain.name, domain.reason]),
  );
  const reports = await readLibraryReports(ctx, options);
  const snapshot = await options.snapshots.ensure(ctx, { recordUsage: false });
  const lines: string[] = ["pi-dual-mem status", ""];
  const usageEntries = (await options.usage?.read())?.entries ?? {};
  const usageDataDir = config?.dataDir ?? "";
  for (const report of reports) {
    const reason = detected.get(report.location);
    lines.push(reason === undefined ? report.label : `${report.label} (auto: ${reason})`);
    if (report.error !== undefined) {
      lines.push(`  unavailable: ${report.error}`);
      continue;
    }
    lines.push(`  dir: ${report.store.dir}`);
    lines.push(`  entries: ${report.entries.length}`);
    if (report.provenance !== undefined) {
      const counts = provenanceCounts(
        report.entries.map((entry) => report.provenance?.[entry.name] ?? "capture"),
      );
      lines.push(
        `  provenance: manual ${counts.manual} · model ${counts.model} · capture ${counts.capture}`,
      );
    }
    const keys = report.entries.map((entry) =>
      usageKey(usageDataDir, report.store.dir, entry.name),
    );
    let injections = 0;
    let reads = 0;
    let lists = 0;
    let neverRead = 0;
    let latestLastUsed: string | undefined;
    for (const key of keys) {
      const counters = usageEntries[key];
      const entryInjections = counters?.injections ?? 0;
      const entryReads = counters?.reads ?? 0;
      const entryLists = counters?.lists ?? 0;
      injections += entryInjections;
      reads += entryReads;
      lists += entryLists;
      if (entryReads === 0 && entryLists === 0) neverRead += 1;
      const lastUsedAt = counters?.lastUsedAt;
      if (
        lastUsedAt !== undefined &&
        (latestLastUsed === undefined || lastUsedAt > latestLastUsed)
      ) {
        latestLastUsed = lastUsedAt;
      }
    }
    lines.push(
      `  counters: injections ${injections} · reads ${reads} · lists ${lists} · never read ${neverRead}`,
    );
    lines.push(`  last used: ${latestLastUsed ?? "never"}`);
    const indexText = renderEntryIndexBlock(report.entries, descriptionLimit);
    const capacity = indexCapacity(report.indexUsage, indexLimit);
    const overBy = Math.max(0, report.indexUsage - indexLimit);
    const usage = `  index: ${report.indexUsage} / ${indexLimit} characters (${percentOf(report.indexUsage, indexLimit)}%) ≈ ${estimateTokens(indexText)} tokens`;
    if (overBy > 0) {
      lines.push(
        `${usage} — over limit by ${overBy} characters; merge or delete entries first; /dual-mem audit lists candidates`,
      );
    } else if (capacity.level === "full") {
      lines.push(
        `${usage} — full; merge or delete entries first; /dual-mem audit lists candidates`,
      );
    } else if (capacity.level === "near") {
      lines.push(`${usage} — near full; /dual-mem audit lists candidates`);
    } else {
      lines.push(usage);
    }
    if (report.invalid > 0) {
      lines.push(`  invalid files: ${report.invalid}`);
    }
  }
  const pendingReview = options.pendingReview;
  const pendingSummary =
    pendingReview === undefined ? { total: 0, shared: 0, local: 0 } : pendingReview.summary();
  if (options.captureStatus !== undefined) {
    const stats = await options.captureStatus(ctx).catch(() => undefined);
    if (stats !== undefined) {
      lines.push(`  capture: active ${stats.active} · outside window ${stats.outsideWindow}`);
      if (stats.refused > 0) lines.push(`  legacy refused: ${stats.refused}`);
    }
  }
  lines.push(formatPendingSummary(pendingSummary));
  if (pendingReview !== undefined) {
    lines.push(...formatPendingReviewDetails(pendingReview.listItems("pending-write")));
  }
  const pendingBacklogWarning = formatPendingBacklogWarningForCount(
    pendingSummary.total,
    config?.curate?.maxPending ?? DEFAULT_CURATE_MAX_PENDING,
  );
  if (pendingBacklogWarning !== undefined) lines.push(pendingBacklogWarning);
  const snapshotProfile = countSnapshotEntries(snapshot.profile ?? "");
  const snapshotGlobal = countSnapshotEntries(snapshot.global);
  const snapshotDomains = countSnapshotEntries(snapshot.domains ?? snapshot.project ?? "");
  const profileCount = reports.find((report) => report.location === "profile")?.entries.length ?? 0;
  const globalCount = reports.find((report) => report.location === "global")?.entries.length ?? 0;
  const domainCount = reports
    .filter((report) => report.location !== "profile" && report.location !== "global")
    .reduce((sum, report) => sum + report.entries.length, 0);
  lines.push(
    `snapshot: profile ${snapshotProfile} (${Math.max(0, profileCount - snapshotProfile)} behind disk), global ${snapshotGlobal} (${Math.max(0, globalCount - snapshotGlobal)} behind disk), domains ${snapshotDomains} (${Math.max(0, domainCount - snapshotDomains)} behind disk)`,
  );
  const budget = snapshot.budget;
  if (budget !== undefined) {
    lines.push(
      `budget: ${budget.used} / ${budget.limit} characters, hidden ${budget.hidden} entries, over limit by ${budget.overLimitBy} characters`,
    );
    if (budget.report !== undefined) {
      lines.push(formatInjectionLine(budget.report));
      const ratio =
        budget.report.capChars > 0 ? budget.report.totalChars / budget.report.capChars : 0;
      if (ratio >= 0.8) {
        lines.push(`injection warning: at ${Math.round(ratio * 100)}% of limits.injection`);
      }
    }
    if (budget.unreadable.length > 0) {
      lines.push(`snapshot warnings: ${budget.unreadable.join("; ")}`);
    }
  } else {
    const used =
      (snapshot.profile ?? "").length +
      snapshot.global.length +
      (snapshot.domains ?? snapshot.project ?? "").length;
    lines.push(
      `budget: legacy snapshot (${used} characters; hidden and over-limit state unavailable)`,
    );
  }
  lines.push(
    `usage file: ${options.usage?.path ?? hostScopedPath(config?.dataDir ?? "", "usage", ".json")}`,
  );
  if (options.provenance !== undefined) {
    const provenanceState = await options.provenance.read();
    lines.push(`provenance file: ${provenanceState.path}`);
    if (!provenanceState.ok) {
      lines.push(`provenance unavailable: ${provenanceState.message ?? provenanceState.path}`);
    }
  }
  ctx.ui.notify(lines.join("\n"), "info");
}
