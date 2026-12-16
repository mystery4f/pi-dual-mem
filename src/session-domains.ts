/**
 * Session-level shared-domain overrides. A `/dual-mem domains` selection is
 * stored as a custom session entry, so the effective activation list can
 * differ from the project configuration for one session without editing
 * `.pi/pi-dual-mem.json`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { DualMemConfig } from "./config.js";

export const SESSION_DOMAINS_CUSTOM_TYPE = "pi-dual-mem:session-domains";

export interface SessionDomainsEntry {
  readonly sessionId: string;
  readonly domains: readonly string[];
  readonly createdAt: string;
}

export function findLatestSessionDomains(
  entries: readonly SessionEntry[],
  sessionId?: string,
): readonly string[] | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.type !== "custom" || entry.customType !== SESSION_DOMAINS_CUSTOM_TYPE) continue;
    const data = entry.data;
    if (!isSessionDomainsEntry(data)) continue;
    if (sessionId !== undefined && data.sessionId !== sessionId) continue;
    return data.domains;
  }
  return undefined;
}

/**
 * Read the active override from a session branch. A fork copies the parent
 * branch, so a missing current-session entry falls back to the newest entry on
 * the branch, matching the snapshot lookup in `src/snapshot.ts`.
 */
export function readSessionDomains(
  entries: readonly SessionEntry[],
  sessionId?: string,
): readonly string[] | undefined {
  return findLatestSessionDomains(entries, sessionId) ?? findLatestSessionDomains(entries);
}

export function persistSessionDomains(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  domains: readonly string[],
): SessionDomainsEntry {
  const entry: SessionDomainsEntry = {
    sessionId: ctx.sessionManager.getSessionId(),
    domains: [...domains],
    createdAt: new Date().toISOString(),
  };
  pi.appendEntry(SESSION_DOMAINS_CUSTOM_TYPE, entry);
  return entry;
}

/**
 * Resolve the effective shared-domain activation list. Without a session
 * override the configuration order is used as-is; with an override, checked
 * optional domains keep the selection order and every detected domain is
 * appended at the end so detection can never be unchecked for the session.
 */
export function resolveActiveDomains(
  config: DualMemConfig,
  selectedDomains?: readonly string[],
): readonly string[] {
  if (selectedDomains === undefined) return config.activeDomains;
  const detectedNames = config.detectedDomains.map((domain) => domain.name);
  const detectedSet = new Set(detectedNames);
  const active: string[] = [];
  const include = (name: string): void => {
    if (!(name in config.domainDefinitions)) return;
    if (!active.includes(name)) active.push(name);
  };
  for (const name of selectedDomains) {
    if (!detectedSet.has(name)) include(name);
  }
  for (const name of detectedNames) include(name);
  return active;
}

function isSessionDomainsEntry(value: unknown): value is SessionDomainsEntry {
  if (typeof value !== "object" || value === null) return false;
  const shape = value as { sessionId?: unknown; domains?: unknown; createdAt?: unknown };
  if (typeof shape.sessionId !== "string" || typeof shape.createdAt !== "string") return false;
  return Array.isArray(shape.domains) && shape.domains.every((name) => typeof name === "string");
}
