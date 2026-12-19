/**
 * Wrapped-line cache for scrollable detail views: wraps raw lines once per
 * content width and reuses them while neither the lines nor the width change,
 * so a large transcript is never re-wrapped on every render or keypress.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export interface WrappedLines {
  /** Wrapped lines for the current raw lines and width (cached between calls). */
  get(rawLines: readonly string[], width: number): readonly string[];
}

export function wrapLine(line: string, width: number): string[] {
  if (line === "") return [""];
  if (width < 1) return [];
  return wrapTextWithAnsi(line, width).map((part) => truncateToWidth(part, width, "…", false));
}

export function createWrappedLinesCache(): WrappedLines {
  let cachedWidth = 0;
  let cachedRawLines: readonly string[] | undefined;
  let cachedWrapped: string[] | undefined;
  return {
    get(rawLines, width): readonly string[] {
      if (cachedWrapped !== undefined && cachedWidth === width && cachedRawLines === rawLines) {
        return cachedWrapped;
      }
      const wrapped: string[] = [];
      for (const line of rawLines) wrapped.push(...wrapLine(line, width));
      cachedWidth = width;
      cachedRawLines = rawLines;
      cachedWrapped = wrapped;
      return wrapped;
    },
  };
}
