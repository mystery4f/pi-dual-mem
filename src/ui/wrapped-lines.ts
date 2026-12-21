/**
 * Wrapped-line helper shared by scrollable detail views: wraps ANSI lines to
 * the content width so wide characters and escape sequences stay intact.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export function wrapLine(line: string, width: number): string[] {
  if (line === "") return [""];
  if (width < 1) return [];
  return wrapTextWithAnsi(line, width).map((part) => truncateToWidth(part, width, "…", false));
}
