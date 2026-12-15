/**
 * Shared domain-heading formatting for the injected prompt and `/dual-mem show`.
 * Both renderers show the same heading and optional entry directory; keeping the
 * shape here prevents one view from drifting from the other.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

export const SELF_DOMAIN_HEADING = "## domains/self";

/** A heading, plus the entry directory as a quoted line when one is known. */
export function renderDomainHeading(heading: string, path?: string): string {
  return path === undefined ? heading : `${heading}\n> ${path}`;
}
