/**
 * Pure status helpers for the memory panel: the config snapshot written to the
 * debug log, and the folded/expanded status lines built from library usage.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { indexCapacity } from "./capacity.js";
import type { DualMemConfig } from "./config.js";
import type { DomainStores } from "./domain-stores.js";
import type { InjectionReport } from "./injection.js";
import { formatPendingSummary, type PendingSummary } from "./pending.js";
import { formatOldestPending } from "./pending-expiry.js";
import { type ExpandedStatus, type FoldedStatus, MUTED_COLOR } from "./ui/status-widget.js";

export interface CaptureCounts {
  readonly unread: number;
  readonly outsideWindow: number;
  readonly refused: number;
}

export interface StatusLines {
  readonly folded: FoldedStatus;
  readonly expanded: ExpandedStatus;
  /** Last injection accounting (ADR-0108); absent on legacy snapshots. */
  readonly injection?: InjectionReport;
}

export function configSnapshot(config: DualMemConfig): Record<string, unknown> {
  return {
    dataDir: config.dataDir,
    limits: {
      indexCharLimit: config.indexCharLimit,
      injectionCharLimit: config.injectionCharLimit,
      entryBodyCharLimit: config.entryBodyCharLimit,
      descriptionCharLimit: config.descriptionCharLimit,
    },
    writePolicy: config.writePolicy,
    debug: { enabled: config.debug.enabled, path: config.debug.path },
    domains: {
      active: config.activeDomains,
      defaults: config.defaultDomains,
      defined: Object.keys(config.domainDefinitions).sort(),
      detected: config.detectedDomains.map((domain) => domain.name),
    },
    warnings: config.warnings.length,
  };
}

export async function buildStatus(
  domainStores: DomainStores,
  ctx: ExtensionContext,
  indexLimit: number,
  pendingSummary: PendingSummary,
  capture?: CaptureCounts,
  injectionReport?: InjectionReport,
): Promise<StatusLines> {
  try {
    const libraries = await domainStores.resolveAll(ctx);
    const states = await Promise.all(libraries.map(async (library) => library.store.read()));
    const usageByLocation = new Map(
      libraries.map((library, index) => [library.location, states[index]?.indexUsage ?? 0]),
    );
    const profile = indexCapacity(usageByLocation.get("profile") ?? 0, indexLimit).percent;
    const global = indexCapacity(usageByLocation.get("global") ?? 0, indexLimit).percent;
    const self = indexCapacity(usageByLocation.get("self") ?? 0, indexLimit).percent;
    const sharedLocations = [...usageByLocation.keys()].filter(
      (location) => location !== "profile" && location !== "global" && location !== "self",
    );
    const shared = sharedLocations.map((location) => usageByLocation.get(location) ?? 0);
    const parts = [styleUsage("P", profile), styleUsage("mem G", global), styleUsage("S", self)];
    if (shared.length > 0) {
      const usageSum = shared.reduce((sum, value) => sum + value, 0);
      parts.push(styleUsage("D", indexCapacity(usageSum, indexLimit * shared.length).percent));
    }
    const dot = `\x1b[${MUTED_COLOR}m·\x1b[0m`;
    const domainCount = libraries.filter(
      (library) => library.location !== "profile" && library.location !== "global",
    ).length;
    const usage = parts.join(` ${dot} `);
    const domainCountStyled = styleCount("domains", domainCount);
    const domainsLabel = `\x1b[${MUTED_COLOR}mdomains\x1b[0m`;
    const badges = renderDomainBadges(libraries.map((library) => library.location));
    const actions: string[] = [];
    actions.push(`\x1b[${MUTED_COLOR}m${formatPendingSummary(pendingSummary)}\x1b[0m`);
    const captureDetail = formatCaptureDetail(capture);
    const expanded: ExpandedStatus = {
      usage,
      ...(actions.length === 0 ? {} : { actions }),
      domainsLabel,
      domains: badges,
      domainsCompact: domainCountStyled,
    };
    const folded: FoldedStatus = {
      usage,
      domains: domainCountStyled,
      ...(pendingSummary.total === 0
        ? {}
        : { pending: stylePending("pending", pendingSummary.total, pendingSummary.oldestDays) }),
      ...(captureDetail === undefined ? {} : { capture: captureDetail }),
    };
    return {
      folded,
      expanded,
      ...(injectionReport === undefined ? {} : { injection: injectionReport }),
    };
  } catch {
    return {
      folded: { usage: "memory unavailable" },
      expanded: {
        usage: "memory unavailable",
        domainsLabel: "",
        domains: [],
        domainsCompact: "",
      },
    };
  }
}

export function formatCaptureDetail(capture: CaptureCounts | undefined): string | undefined {
  if (capture === undefined) return undefined;
  const fields: string[] = [];
  if (capture.unread > 0) fields.push(`${capture.unread} unread`);
  if (capture.outsideWindow > 0) fields.push(`${capture.outsideWindow} outside`);
  return fields.length === 0
    ? undefined
    : `\x1b[${MUTED_COLOR}mcapture ${fields.join(" · ")}\x1b[0m`;
}

/** Muted label with a usage percentage colored green, amber or red at 70% and 90%. */
function styleUsage(label: string, percent: number): string {
  const color =
    percent >= 90 ? "38;2;224;108;108" : percent >= 70 ? "38;2;222;141;90" : "38;2;104;183;141";
  return `\x1b[${MUTED_COLOR}m${label}\x1b[0m \x1b[${color}m${percent}%\x1b[0m`;
}

/** Muted label with a green entry count. */
function styleCount(label: string, count: number): string {
  return `\x1b[${MUTED_COLOR}m${label}\x1b[0m \x1b[38;2;104;183;141m${count}\x1b[0m`;
}

/** Muted label with an amber count for pending candidates awaiting review. */
function stylePending(label: string, count: number, oldestDays?: number): string {
  const base = `\x1b[${MUTED_COLOR}m${label}\x1b[0m \x1b[38;2;222;141;90m${count}\x1b[0m`;
  if (oldestDays === undefined) return base;
  return `${base} \x1b[${MUTED_COLOR}m· ${formatOldestPending(oldestDays)}\x1b[0m`;
}

const DOMAIN_BADGE_COLORS = [
  "38;2;167;152;215",
  "38;2;105;173;208",
  "38;2;222;141;90",
  "38;2;93;179;186",
];

/** Colored badges naming the profile library, this session's self and active shared domains. */
function renderDomainBadges(locations: readonly string[]): string[] {
  const badges = ["\x1b[38;2;167;152;215m● profile\x1b[0m", "\x1b[38;2;104;183;141m● self\x1b[0m"];
  const shared = locations.filter(
    (location) => location !== "profile" && location !== "global" && location !== "self",
  );
  shared.forEach((name, index) => {
    const color = DOMAIN_BADGE_COLORS[index % DOMAIN_BADGE_COLORS.length] ?? "38;2;167;152;215";
    badges.push(`\x1b[${color}m● ${name}\x1b[0m`);
  });
  return badges;
}
