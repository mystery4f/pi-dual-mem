/**
 * Shared display-text primitives: terminal-width clipping, one-line
 * flattening and character-budget truncation. Panels, doctor output, review
 * and recall text use these helpers so width handling, ellipsis conventions
 * and control-character policy live in one place.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import {
  replaceControlCharacters,
  stripTerminalSequences,
  truncateToWidth,
} from "@earendil-works/pi-tui";

/**
 * One terminal control sequence: CSI (`ESC [` parameters, intermediates and final
 * byte, or the 8-bit CSI introducing them directly), or a string sequence
 * (OSC/DCS/SOS/PMC/APC) ended by BEL or ST, or a lone `ESC`. Parameters cannot hold
 * a terminator and string sequences stop at the next `ESC`, BEL or ST, so text
 * after an unterminated sequence survives.
 */
const CONTROL_SEQUENCE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
  /\u001B(?:\[[0-?]*[ -/]*[@-~]|[PX^_][^\u0007\u001B\u009C]*(?:\u0007|\u001B\\|\u009C)|][^\u0007\u001B\u009C]*(?:\u0007|\u001B\\|\u009C))|\u009B[0-?]*[ -/]*[@-~]/g;

/**
 * C0 except tab/LF, DEL, C1, Unicode bidi controls and interlinear annotation
 * controls. Carriage return is removed as a C0 control.
 */
const CONTROL_CHARACTER =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\p{Bidi_Control}\uFFF9-\uFFFB]/gu;

/**
 * Remove terminal control sequences and control characters instead of replacing
 * them with spaces. Used by surfaces that must drop every repaint or bidirectional
 * override rather than preserve one cell per control.
 */
export function sanitizeTerminalText(text: string): string {
  return text.replace(CONTROL_SEQUENCE, "").replace(CONTROL_CHARACTER, "");
}

/**
 * Strip terminal control sequences and replace remaining control characters
 * with spaces while preserving explicit line breaks.
 */
export function sanitizeDisplayText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => replaceControlCharacters(stripTerminalSequences(line)))
    .join("\n");
}

/** Whitespace policy for {@link oneLine}. */
export type OneLineWhitespace = "collapse" | "line-breaks" | "newlines";

export interface OneLineOptions {
  /** Strip terminal sequences and control characters before flattening. */
  readonly sanitize?: boolean;
  /**
   * `collapse` turns every whitespace run into one space; `line-breaks`
   * collapses whitespace around newlines only; `newlines` replaces each line
   * break with a space and leaves other spacing untouched.
   *
   * @default "collapse"
   */
  readonly whitespace?: OneLineWhitespace;
}

/** Flatten text to one line using the requested whitespace policy. */
export function oneLine(text: string, options: OneLineOptions = {}): string {
  const { sanitize = false, whitespace = "collapse" } = options;
  const source = sanitize ? sanitizeDisplayText(text) : text;
  if (whitespace === "line-breaks") return source.replace(/\s*\n\s*/g, " ").trim();
  if (whitespace === "newlines") {
    return source.replace(/\r\n?/g, "\n").replace(/\n/g, " ").trim();
  }
  return source.replace(/\s+/g, " ").trim();
}

export interface TruncateOptions {
  /** Suffix appended when the text is shortened. @default "…" */
  readonly ellipsis?: string;
  /**
   * Clip the text without a suffix when the character budget cannot fit the
   * ellipsis. Defaults to false, which always appends the ellipsis.
   */
  readonly clipWhenNoRoom?: boolean;
}

/**
 * Shorten text to a character budget counted like `String#length`. Use
 * {@link clipWidth} when the budget is terminal columns instead of characters.
 */
export function truncate(text: string, maxChars: number, options: TruncateOptions = {}): string {
  const { ellipsis = "…", clipWhenNoRoom = false } = options;
  if (maxChars <= 0) {
    if (clipWhenNoRoom) return "";
    return text.length <= maxChars ? text : ellipsis;
  }
  if (text.length <= maxChars) return text;
  if (clipWhenNoRoom && maxChars <= ellipsis.length) return text.slice(0, maxChars);
  return `${text.slice(0, maxChars - ellipsis.length)}${ellipsis}`;
}

/** Clip styled text to a display width, marking truncation with an ellipsis. */
export function clipWidth(text: string, width: number): string {
  const safeWidth = Math.max(1, Math.floor(width));
  return truncateToWidth(text, safeWidth, "…", false);
}
