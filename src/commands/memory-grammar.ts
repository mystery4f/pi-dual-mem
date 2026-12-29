/**
 * Argument grammar and usage text for `/dual-mem`.
 *
 * Pure helpers shared by the dispatcher and handlers so tokenizing,
 * arity checks and request validation are testable without registering the command.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { DREAM_ROUND_REQUEST_MAX_CHARS } from "../dream-journal.js";

export interface ParsedCommandArgs {
  readonly action: string;
  readonly parts: readonly string[];
}

export interface DomainNewArgs {
  readonly name: string;
  readonly description: string;
}

/** Split `/dual-mem` arguments into the first token (action) and every token. */
export function parseCommandArgs(args: string): ParsedCommandArgs {
  const parts = args.trim() === "" ? [] : args.trim().split(/\s+/);
  return { action: parts[0] ?? "status", parts };
}

/** Reject dream round requests that exceed the cap or carry reserved tags. */
export function dreamRoundRequestError(request: string): string | undefined {
  if (request.length > DREAM_ROUND_REQUEST_MAX_CHARS)
    return `Dream round request must be at most ${DREAM_ROUND_REQUEST_MAX_CHARS} characters.`;
  const reservedTag = [
    "<memory-data>",
    "</memory-data>",
    "<round-request>",
    "</round-request>",
  ].find((tag) => request.includes(tag));
  if (reservedTag !== undefined)
    return `Dream round request cannot contain the reserved tag ${reservedTag}.`;
  return undefined;
}

/** Parse the optional `/dual-mem log [n]` limit: positive integer, default 10. */
export function parseLogLimit(rawLimit: string | undefined): number | undefined {
  const limit = rawLimit === undefined ? 10 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit <= 0) return undefined;
  return limit;
}

/** Parse the optional `/dual-mem feedback [n]` limit: integer 1-50, default 10. */
export function parseFeedbackLimit(rawLimit: string | undefined): number | undefined {
  const limit = rawLimit === undefined ? 10 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) return undefined;
  return limit;
}

/** True for `captures`, `captures clear` and `captures clear archive`. */
export function isValidCapturesArgs(args: readonly string[]): boolean {
  return (
    args.length === 0 ||
    (args[0] === "clear" && (args.length === 1 || (args.length === 2 && args[1] === "archive")))
  );
}

/** Parse `domain new <name> <description...>` tokens; undefined for other shapes. */
export function parseDomainNewArgs(parts: readonly string[]): DomainNewArgs | undefined {
  if (parts[1] !== "new" || parts.length < 4) return undefined;
  return { name: parts[2] ?? "", description: parts.slice(3).join(" ") };
}

/** Parse `domain update <name> <description...>` tokens; undefined for other shapes. */
export function parseDomainUpdateArgs(parts: readonly string[]): DomainNewArgs | undefined {
  if (parts[1] !== "update" || parts.length < 4) return undefined;
  return { name: parts[2] ?? "", description: parts.slice(3).join(" ") };
}

/** Join remaining tokens into one trimmed request string. */
export function joinRequestText(parts: readonly string[]): string {
  return parts.join(" ").trim();
}

/** True when `show` accepts the target: all, profile, global, self or a configured domain. */
export function isKnownShowTarget(target: string, domainNames: readonly string[]): boolean {
  return (
    target === "all" ||
    target === "profile" ||
    target === "global" ||
    target === "self" ||
    domainNames.includes(target)
  );
}

export const COMMAND_USAGE =
  "Usage: /dual-mem status [reset] | /dual-mem show [all|profile|global|self|<domain>] | /dual-mem search <query...> | /dual-mem captures [clear [archive]] | /dual-mem audit | /dual-mem doctor | /dual-mem conflicts | /dual-mem domains | /dual-mem domain new|update <name> <description> | /dual-mem config | /dual-mem config-fill | /dual-mem refresh | /dual-mem log [n] | /dual-mem undo | /dual-mem memory | /dual-mem pending | /dual-mem quarantine [list|show|delete] [id] | /dual-mem trash [list|restore <name>|purge] | /dual-mem dream-nightly [focus...] | /dual-mem dream-session-end [focus...] | /dual-mem dream-say <text...> | /dual-mem dream-retry | /dual-mem dream-reset | /dual-mem dream-view [full|light] | /dual-mem dream-stats | /dual-mem feedback [n]";
