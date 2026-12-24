/**
 * Combined above-editor panel for pi-dual-mem: draws one border around the
 * persistent status widget and the transient dream progress widget so both
 * belong to the same plugin frame; an expanded card gets its own inner border.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import {
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { DreamProgress } from "../dream-run.js";
import { formatDreamProgress } from "./dream-progress-widget.js";
import {
  type ExpandedStatus,
  type FoldedStatus,
  formatExpanded,
  formatFolded,
  MUTED_COLOR,
  padWidgetLines,
} from "./status-widget.js";

const ESC = String.fromCharCode(27);
const RESET = `${ESC}[0m`;
const TITLE = "pi-dual-mem";
const MIN_BOX_WIDTH = 4;

function muted(text: string): string {
  return `${ESC}[${MUTED_COLOR}m${text}${RESET}`;
}

export interface PanelStatus {
  readonly folded: FoldedStatus;
  readonly expanded: ExpandedStatus;
}

export interface PanelWidgetOptions {
  readonly status: PanelStatus;
  readonly progress?: DreamProgress;
  readonly isStatusExpanded: () => boolean;
  readonly onToggleStatus: () => void;
  readonly isProgressExpanded: () => boolean;
  readonly onToggleProgress: () => void;
}

function fitLine(line: string, width: number): string {
  if (width <= 0) return "";
  const clipped = truncateToWidth(line, width, "…", false);
  return `${clipped}${" ".repeat(Math.max(0, width - visibleWidth(clipped)))}`;
}

function topBorder(width: number): string {
  const inner = Math.max(0, width - 2);
  const titleSegment = `─ ${TITLE} `;
  if (visibleWidth(titleSegment) <= inner) {
    const fill = inner - visibleWidth(titleSegment);
    return muted(`╭${titleSegment}${"─".repeat(fill)}╮`);
  }
  return muted(`╭${"─".repeat(inner)}╮`);
}

function bottomBorder(width: number): string {
  return muted(`╰${"─".repeat(Math.max(0, width - 2))}╯`);
}

function contentLine(content: string, innerWidth: number): string {
  return `${muted("│")} ${fitLine(content, innerWidth)} ${muted("│")}`;
}

/** Wrap expanded card rows in an inner border inside the panel frame. */
function innerBox(lines: readonly string[], width: number): string[] {
  if (lines.length === 0) return [];
  if (width < 6) return [...lines];
  const contentWidth = width - 4;
  const top = muted(`╭${"─".repeat(width - 2)}╮`);
  const bottom = muted(`╰${"─".repeat(width - 2)}╯`);
  return [top, ...lines.map((line) => contentLine(line, contentWidth)), bottom];
}

export class PanelWidget implements Component {
  private lastStatusRows = 0;
  private lastProgressRows = 0;

  constructor(private readonly options: PanelWidgetOptions) {}

  invalidate(): void {}

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    const row = Number.isFinite(event.y) ? Math.floor(event.y) : 0;
    const statusStart = 1;
    const statusEnd = statusStart + this.lastStatusRows;
    const progressStart = statusEnd;
    const progressEnd = progressStart + this.lastProgressRows;
    if (this.options.progress !== undefined && row >= progressStart && row < progressEnd) {
      this.options.onToggleProgress();
    } else {
      this.options.onToggleStatus();
    }
    return { handled: true };
  }

  render(width: number): readonly string[] {
    if (!Number.isFinite(width) || width < 1) return [""];
    const safeWidth = Math.max(1, Math.floor(width));
    const boxWidth = safeWidth - 2;
    if (boxWidth < MIN_BOX_WIDTH) {
      const inner = Math.max(1, safeWidth - 2);
      const statusLines = this.options.isStatusExpanded()
        ? formatExpanded(this.options.status.expanded, inner)
        : [formatFolded(this.options.status.folded, inner)];
      const progressLines =
        this.options.progress === undefined
          ? []
          : formatDreamProgress(this.options.progress, inner, this.options.isProgressExpanded());
      return padWidgetLines([...statusLines, ...progressLines], safeWidth);
    }
    const innerWidth = boxWidth - 4;
    const statusExpanded = this.options.isStatusExpanded();
    const statusBoxed = statusExpanded && innerWidth >= 6;
    const rawStatus = statusExpanded
      ? formatExpanded(this.options.status.expanded, statusBoxed ? innerWidth - 4 : innerWidth)
      : [formatFolded(this.options.status.folded, innerWidth)];
    const statusLines = statusBoxed ? innerBox(rawStatus, innerWidth) : rawStatus;
    const progressExpanded = this.options.isProgressExpanded();
    const progressBoxed = progressExpanded && innerWidth >= 6;
    const rawProgress =
      this.options.progress === undefined
        ? []
        : formatDreamProgress(
            this.options.progress,
            progressBoxed ? innerWidth - 4 : innerWidth,
            progressExpanded,
          );
    const progressLines = progressBoxed ? innerBox(rawProgress, innerWidth) : rawProgress;
    this.lastStatusRows = statusLines.length;
    this.lastProgressRows = progressLines.length;

    const lines = [topBorder(boxWidth)];
    for (const line of statusLines) lines.push(contentLine(line, innerWidth));
    for (const line of progressLines) lines.push(contentLine(line, innerWidth));
    lines.push(bottomBorder(boxWidth));
    return lines.map((line) => ` ${line} `);
  }
}
