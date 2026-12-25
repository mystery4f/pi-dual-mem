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
import { muted } from "./palette.js";
import {
  type ExpandedStatus,
  type FoldedStatus,
  formatExpanded,
  formatFolded,
  padWidgetLines,
} from "./status-widget.js";

const TITLE = "pi-dual-mem";
const MIN_BOX_WIDTH = 4;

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

type RowOwner = "border" | "status" | "progress";

interface RenderSegment {
  readonly owner: RowOwner;
  readonly rows: readonly string[];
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
  private rowOwners: RowOwner[] = [];

  constructor(private readonly options: PanelWidgetOptions) {}

  invalidate(): void {}

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    const row = Number.isFinite(event.y) ? Math.floor(event.y) : 0;
    if (this.rowOwners[row] === "progress") this.options.onToggleProgress();
    else this.options.onToggleStatus();
    return { handled: true };
  }

  render(width: number): readonly string[] {
    if (!Number.isFinite(width) || width < 1) {
      this.rowOwners = [];
      return [""];
    }
    const safeWidth = Math.max(1, Math.floor(width));
    const boxWidth = safeWidth - 2;
    if (boxWidth < MIN_BOX_WIDTH) return this.renderNarrow(safeWidth);

    const innerWidth = boxWidth - 4;
    const segments: RenderSegment[] = [];
    segments.push({ owner: "border", rows: [topBorder(boxWidth)] });
    segments.push({ owner: "status", rows: this.statusRows(innerWidth) });
    if (this.options.progress !== undefined) {
      segments.push({ owner: "progress", rows: this.progressRows(innerWidth) });
    }
    segments.push({ owner: "border", rows: [bottomBorder(boxWidth)] });

    const lines: string[] = [];
    const owners: RowOwner[] = [];
    for (const segment of segments) {
      for (const row of segment.rows) {
        lines.push(segment.owner === "border" ? row : contentLine(row, innerWidth));
        owners.push(segment.owner);
      }
    }
    this.rowOwners = owners;
    return lines.map((line) => ` ${line} `);
  }

  private statusRows(innerWidth: number): string[] {
    const expanded = this.options.isStatusExpanded();
    const boxed = expanded && innerWidth >= 6;
    const raw = expanded
      ? formatExpanded(this.options.status.expanded, boxed ? innerWidth - 4 : innerWidth)
      : [formatFolded(this.options.status.folded, innerWidth)];
    return boxed ? innerBox(raw, innerWidth) : raw;
  }

  private progressRows(innerWidth: number): string[] {
    const progress = this.options.progress;
    if (progress === undefined) return [];
    const expanded = this.options.isProgressExpanded();
    const boxed = expanded && innerWidth >= 6;
    const raw = formatDreamProgress(progress, boxed ? innerWidth - 4 : innerWidth, expanded);
    return boxed ? innerBox(raw, innerWidth) : raw;
  }

  private renderNarrow(safeWidth: number): readonly string[] {
    const inner = Math.max(1, safeWidth - 2);
    const segments: RenderSegment[] = [{ owner: "status", rows: this.statusRows(inner) }];
    if (this.options.progress !== undefined) {
      segments.push({ owner: "progress", rows: this.progressRows(inner) });
    }
    const rows = segments.flatMap((segment) => [...segment.rows]);
    this.rowOwners = segments.flatMap((segment) => segment.rows.map(() => segment.owner));
    return padWidgetLines(rows, safeWidth);
  }
}
