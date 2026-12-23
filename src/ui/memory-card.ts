/**
 * Shared card renderer for the `dual_mem_` tools. The card carries the
 * tool name, scope and category on its first line and keeps the raw arguments
 * out of the transcript.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

export type MemoryCardStatus = "pending" | "success" | "error";

export interface MemoryCardOptions {
  readonly toolName: string;
  readonly scope?: string;
  readonly category?: string;
  /** Extra label used by delete calls: "Keyword match". */
  readonly matchLabel?: string;
  readonly status?: MemoryCardStatus;
  readonly statusText?: string;
  /** Always-visible summary lines. */
  readonly summary?: readonly string[];
  /** Full content shown only while the tool row is expanded. */
  readonly expandedDetails?: readonly string[];
  /** Candidate list shown even before expansion, as required for write errors. */
  readonly candidates?: readonly string[];
  readonly expanded?: boolean;
}

export function scopeBadge(scope: string): string {
  return scope
    .split("→")
    .map((part) =>
      part === "profile" || part === "global" || part === "all" || part.startsWith("domain:")
        ? part
        : `domain:${part}`,
    )
    .join("→");
}

function scopeColor(badge: string): ThemeColor {
  if (badge === "profile" || badge === "global") return "accent";
  if (badge === "all") return "muted";
  return "success";
}

const CATEGORY_COLORS: Readonly<Record<string, ThemeColor>> = {
  preference: "accent",
  architecture: "toolTitle",
  decision: "warning",
  convention: "success",
  gotcha: "error",
  workflow: "muted",
};
export function categoryColor(category: string): ThemeColor {
  return CATEGORY_COLORS[category] ?? "muted";
}

const STATUS_COLORS: Readonly<Record<MemoryCardStatus, ThemeColor>> = {
  pending: "muted",
  success: "success",
  error: "error",
};

export class MemoryCard implements Component {
  constructor(
    private readonly options: MemoryCardOptions,
    private readonly theme: Theme,
  ) {}

  invalidate(): void {}

  render(width: number): readonly string[] {
    const safeWidth = Math.max(20, Math.floor(width));
    const border = (text: string) => this.theme.fg("border", text);
    const title = this.renderTitle();
    const titleWidth = Math.max(1, safeWidth - 6);
    const fittedTitle = truncateToWidth(title, titleWidth, "…", false);
    const filler = "─".repeat(Math.max(1, safeWidth - 5 - visibleWidth(fittedTitle)));
    const lines = [`${border("╭─ ")}${fittedTitle}${border(` ${filler}╮`)}`];

    const contentWidth = Math.max(1, safeWidth - 4);
    const body = [
      ...(this.options.statusText === undefined ? [] : [this.renderStatus()]),
      ...(this.options.summary ?? []),
      ...this.renderCandidates(),
      ...(this.options.expanded ? (this.options.expandedDetails ?? []) : []),
    ];
    const bodyLines = body.length === 0 ? [this.theme.fg("muted", "(empty)")] : body;
    for (const line of bodyLines) {
      for (const wrapped of this.wrapLine(line, contentWidth)) {
        lines.push(`${border("│")} ${this.pad(wrapped, contentWidth)} ${border("│")}`);
      }
    }
    lines.push(border(`╰${"─".repeat(safeWidth - 2)}╯`));
    return lines;
  }

  private renderTitle(): string {
    const badges: string[] = [];
    if (this.options.scope !== undefined) {
      const badge = scopeBadge(this.options.scope);
      badges.push(this.theme.fg(scopeColor(badge), `[${badge}]`));
    }
    if (this.options.matchLabel !== undefined) {
      badges.push(this.theme.fg("muted", `[${this.options.matchLabel}]`));
    }
    if (this.options.category !== undefined) {
      const color = categoryColor(this.options.category);
      badges.push(this.theme.fg(color, `[${this.options.category}]`));
    }
    return [this.theme.fg("toolTitle", this.options.toolName), ...badges].join(" ");
  }

  private renderStatus(): string {
    const status = this.options.status ?? "pending";
    return this.theme.fg(STATUS_COLORS[status], this.options.statusText ?? "");
  }

  private renderCandidates(): string[] {
    const candidates = this.options.candidates ?? [];
    if (candidates.length === 0) return [];
    return [this.theme.fg("muted", "Candidates:"), ...candidates];
  }

  private wrapLine(line: string, width: number): string[] {
    if (line === "") return [""];
    return wrapTextWithAnsi(line, width).map((part) => truncateToWidth(part, width, "…", false));
  }

  private pad(text: string, width: number): string {
    return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
  }
}

export function firstLine(text: string, maxLength = 120): string {
  const singleLine = text.replace(/\s*\n\s*/g, " ").trim();
  if (singleLine === "") return "(empty)";
  return singleLine.length > maxLength ? `${singleLine.slice(0, maxLength - 1)}…` : singleLine;
}

export function formatUsage(usage: number, charLimit: number): string {
  return `${usage.toLocaleString("en-US")} / ${charLimit.toLocaleString("en-US")} chars`;
}
