/**
 * Shared terminal styling tokens for the above-editor widgets and overlays.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
export const ESC = String.fromCharCode(27);
export const RESET = `${ESC}[0m`;
export const MUTED_COLOR = "38;2;118;129;134";

export function muted(text: string): string {
  return `${ESC}[${MUTED_COLOR}m${text}${RESET}`;
}

export function styled(text: string, color: string): string {
  return `${ESC}[${color}m${text}${RESET}`;
}
