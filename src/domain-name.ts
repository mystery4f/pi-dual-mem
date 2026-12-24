/**
 * The one definition of a shared-domain name. Configuration, detectors and
 * tools all validate against these rules, so a detector cannot introduce a
 * name the rest of the plugin would reject.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/** A shared-domain name: lowercase letter first, then lowercase, digits, hyphens. */
export const DOMAIN_NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
export const RESERVED_DOMAIN_NAMES = ["self", "global", "profile"] as const;

/** Why a domain name is rejected: wrong shape or a reserved library name. */
export type DomainNameIssue = "pattern" | "reserved";

/** The one domain-name validation rule shared by config, writers, tools and bundles. */
export function domainNameIssue(name: string): DomainNameIssue | undefined {
  if (!DOMAIN_NAME_PATTERN.test(name)) return "pattern";
  if ((RESERVED_DOMAIN_NAMES as readonly string[]).includes(name)) return "reserved";
  return undefined;
}

/** A domain name is valid when it matches the pattern and is not reserved. */
export function isValidDomainName(name: string): boolean {
  return domainNameIssue(name) === undefined;
}
