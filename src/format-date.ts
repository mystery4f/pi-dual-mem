/**
 * Shared timestamp formatting for human-facing command and tool output.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/** Format an ISO timestamp as `YYYY-MM-DD HH:mm` (UTC), or undefined when unparsable. */
export function formatDate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString().slice(0, 16).replace("T", " ");
}
