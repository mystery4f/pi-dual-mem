/**
 * Read-only TUI panel for durable dream transcripts: pick a project, then
 * scroll its checkpoint metadata, live dream progress and conversation
 * entries (kind, date and full text). Escape closes the panel; no durable
 * files are written. The host feeds new loads while the panel stays open, so
 * a running dream becomes visible without closing the overlay.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type {
  DreamViewProgress,
  DreamViewProjectData,
  DreamViewProjectLoad,
  DreamViewProjectSummary,
} from "../dream-view.js";
import { formatDate } from "../format-date.js";
import { STAGE_LABELS } from "./dream-progress-widget.js";
import { createWrappedLinesCache, type WrappedLines, wrapLine } from "./wrapped-lines.js";

export interface DreamViewPanelKeybindings {
  matches(data: string, binding: string): boolean;
}

export interface DreamViewPanelOptions {
  readonly theme: Theme;
  readonly keybindings: DreamViewPanelKeybindings;
  readonly projects: readonly DreamViewProjectSummary[];
  readonly root?: string;
  readonly error?: string;
  readonly loadProject: (project: DreamViewProjectSummary) => Promise<DreamViewProjectLoad>;
  readonly requestRender?: () => void;
  readonly done: () => void;
  /** Maximum transcript lines shown in the detail viewport (default 16). */
  readonly visibleRows?: number;
  /** Maximum project rows shown before the project list scrolls (default 10). */
  readonly projectRows?: number;
  /** Whether the selected project's dream is still running (drives the live label). */
  readonly isDreamRunning?: () => boolean;
}

type ViewMode = "projects" | "detail";

interface DetailState {
  readonly project: DreamViewProjectSummary;
  readonly status: "loading" | "ready" | "error";
  readonly data?: DreamViewProjectData;
  readonly message?: string;
}

const DEFAULT_VISIBLE_ROWS = 16;
const DEFAULT_PROJECT_ROWS = 10;

export class DreamViewPanel implements Component {
  capturesViewportInput = true;
  private mode: ViewMode = "projects";
  private cursorIndex = 0;
  private finished = false;
  private detail: DetailState | undefined;
  private scrollOffset = 0;
  private detailLoadToken = 0;
  private detailTotalLines = 0;
  private cachedDetailRawLines: readonly string[] | undefined;
  private cachedDetailData: DreamViewProjectData | undefined;
  private readonly wrappedCache: WrappedLines = createWrappedLinesCache();
  private readonly visibleRows: number;
  private readonly projectRows: number;

  constructor(private readonly options: DreamViewPanelOptions) {
    this.visibleRows = Math.max(1, Math.floor(options.visibleRows ?? DEFAULT_VISIBLE_ROWS));
    this.projectRows = Math.max(1, Math.floor(options.projectRows ?? DEFAULT_PROJECT_ROWS));
  }

  get isFinished(): boolean {
    return this.finished;
  }

  get cursor(): number {
    return this.cursorIndex;
  }

  get currentMode(): ViewMode {
    return this.mode;
  }

  get scroll(): number {
    return this.scrollOffset;
  }

  invalidate(): void {
    this.cachedDetailData = undefined;
    this.cachedDetailRawLines = undefined;
  }

  /**
   * Apply a newer load of the selected project (from the host's refresh poll or
   * a streamed partial load) without leaving the detail view or moving the
   * scroll position beyond the new bounds.
   */
  updateDetail(project: DreamViewProjectSummary, load: DreamViewProjectLoad): void {
    if (this.finished || this.mode !== "detail") return;
    if (this.detail?.project.directory !== project.directory) return;
    if (load.ok) {
      this.detail = { project, status: "ready", data: load.data };
    } else {
      this.detail = {
        project,
        status: "error",
        message: load.message,
        ...(load.partial === undefined ? {} : { data: load.partial }),
      };
    }
    this.cachedDetailData = undefined;
    this.cachedDetailRawLines = undefined;
    this.requestRender();
  }

  handleInput(data: string): void {
    if (this.finished) return;
    const isCancel =
      this.options.keybindings.matches(data, "tui.select.cancel") ||
      data === "\x1b" ||
      data === "q";
    if (this.mode === "projects") {
      this.handleProjectsInput(data, isCancel);
      return;
    }
    this.handleDetailInput(data, isCancel);
  }

  render(width: number): readonly string[] {
    const safeWidth = Math.max(20, Math.floor(width));
    const border = (text: string): string => this.options.theme.fg("border", text);
    const titleText =
      this.mode === "projects"
        ? `Dream transcripts (${this.options.projects.length})`
        : `Dream transcript — ${this.detail?.project.name ?? ""}`;
    const title = this.options.theme.fg("toolTitle", titleText);
    const titleWidth = Math.max(1, safeWidth - 6);
    const fittedTitle = truncateToWidth(title, titleWidth, "…", false);
    const filler = "─".repeat(Math.max(1, safeWidth - 5 - visibleWidth(fittedTitle)));
    const lines: string[] = [`${border("╭─ ")}${fittedTitle}${border(` ${filler}╮`)}`];
    const contentWidth = Math.max(1, safeWidth - 4);
    const body = this.buildBody(contentWidth);
    for (const line of body) {
      for (const wrapped of wrapLine(line, contentWidth)) {
        lines.push(`${border("│")} ${this.pad(wrapped, contentWidth)} ${border("│")}`);
      }
    }
    lines.push(border(`╰${"─".repeat(safeWidth - 2)}╯`));
    return lines;
  }

  private handleProjectsInput(data: string, isCancel: boolean): void {
    if (isCancel) {
      this.finish();
      return;
    }
    const count = this.options.projects.length;
    if (count === 0) return;
    if (this.options.keybindings.matches(data, "tui.select.up") || data === "k") {
      this.cursorIndex = (this.cursorIndex - 1 + count) % count;
      this.requestRender();
      return;
    }
    if (this.options.keybindings.matches(data, "tui.select.down") || data === "j") {
      this.cursorIndex = (this.cursorIndex + 1) % count;
      this.requestRender();
      return;
    }
    if (this.options.keybindings.matches(data, "tui.select.confirm") || data === "\r") {
      this.openSelectedProject();
    }
  }

  private handleDetailInput(data: string, isCancel: boolean): void {
    if (isCancel) {
      this.finish();
      return;
    }
    if (
      data === "b" ||
      data === "h" ||
      data === "\x1b[D" ||
      this.options.keybindings.matches(data, "tui.select.left")
    ) {
      this.backToProjects();
      return;
    }
    if (
      this.options.keybindings.matches(data, "tui.select.up") ||
      data === "k" ||
      data === "\x1b[A"
    ) {
      this.scrollBy(-1);
      return;
    }
    if (
      this.options.keybindings.matches(data, "tui.select.down") ||
      data === "j" ||
      data === "\x1b[B"
    ) {
      this.scrollBy(1);
      return;
    }
    if (data === "\x1b[5~" || data === "pageup" || data === "u") {
      this.scrollBy(-this.visibleRows);
      return;
    }
    if (data === "\x1b[6~" || data === "pagedown" || data === "d") {
      this.scrollBy(this.visibleRows);
    }
  }

  private openSelectedProject(): void {
    const project = this.options.projects[this.cursorIndex];
    if (project === undefined) return;
    this.mode = "detail";
    this.detail = { project, status: "loading" };
    this.scrollOffset = 0;
    this.detailTotalLines = 0;
    this.invalidate();
    const token = ++this.detailLoadToken;
    this.requestRender();
    void this.options
      .loadProject(project)
      .then((result) => {
        if (this.finished || token !== this.detailLoadToken || this.mode !== "detail") return;
        this.detail = result.ok
          ? { project, status: "ready", data: result.data }
          : {
              project,
              status: "error",
              message: result.message,
              ...(result.partial === undefined ? {} : { data: result.partial }),
            };
        this.invalidate();
        this.scrollOffset = 0;
        this.requestRender();
      })
      .catch((error: unknown) => {
        if (this.finished || token !== this.detailLoadToken || this.mode !== "detail") return;
        this.detail = {
          project,
          status: "error",
          message: `Could not read durable dream transcript: ${
            error instanceof Error ? error.message : String(error)
          }`,
        };
        this.invalidate();
        this.scrollOffset = 0;
        this.requestRender();
      });
  }

  private backToProjects(): void {
    this.mode = "projects";
    this.detail = undefined;
    this.detailLoadToken += 1;
    this.detailTotalLines = 0;
    this.invalidate();
    this.scrollOffset = 0;
    this.requestRender();
  }

  private scrollBy(delta: number): void {
    const maxOffset =
      this.detailTotalLines > 0
        ? Math.max(0, this.detailTotalLines - this.visibleRows)
        : this.scrollOffset + Math.max(0, delta);
    const next = Math.max(0, Math.min(maxOffset, this.scrollOffset + delta));
    if (next === this.scrollOffset) return;
    this.scrollOffset = next;
    this.requestRender();
  }

  private buildBody(contentWidth: number): string[] {
    if (this.mode === "projects") return this.projectsBody();
    return this.detailBody(contentWidth);
  }

  private projectsBody(): string[] {
    const muted = (text: string): string => this.options.theme.fg("muted", text);
    const body: string[] = [];
    if (this.options.error !== undefined) {
      body.push(this.options.theme.fg("warning", this.options.error));
      body.push(muted("Esc close"));
      return body;
    }
    if (this.options.projects.length === 0) {
      body.push(muted("No durable dream transcripts found."));
      if (this.options.root !== undefined) body.push(muted(`Looked in ${this.options.root}`));
      body.push(muted("Run /dual-mem dream-run to create one."));
      body.push(muted("Esc close"));
      return body;
    }
    if (this.options.root !== undefined) body.push(muted(this.options.root));
    const count = this.options.projects.length;
    const { start, end } = this.windowRange(count, this.cursorIndex, this.projectRows);
    if (start > 0) body.push(muted(`… ${start} above`));
    for (let index = start; index < end; index += 1) {
      const project = this.options.projects[index];
      if (project === undefined) continue;
      const focused = index === this.cursorIndex;
      const cursor = focused ? this.options.theme.fg("accent", "❯") : " ";
      const name = this.options.theme.fg(focused ? "accent" : "toolTitle", project.name);
      body.push(`${cursor} ${name}`);
    }
    if (end < count) body.push(muted(`… ${count - end} below`));
    body.push(muted("Cursor: ↑↓ move · Enter open · Esc close"));
    return body;
  }

  private detailBody(contentWidth: number): string[] {
    const theme = this.options.theme;
    const muted = (text: string): string => theme.fg("muted", text);
    const detail = this.detail;
    if (detail === undefined) return [muted("Esc close")];
    if (detail.status === "loading") {
      return [muted("Loading transcript…"), muted("Esc close")];
    }
    const data = detail.data;
    if (data === undefined) {
      return [
        theme.fg("warning", detail.message ?? "Could not read durable dream transcript."),
        muted("←/b projects · Esc close"),
      ];
    }
    // Raw lines are rebuilt only when the loaded data changes; wrapping is
    // cached per content width, so scrolling and keypresses never re-wrap the
    // whole transcript.
    if (this.cachedDetailData !== data || this.cachedDetailRawLines === undefined) {
      this.cachedDetailData = data;
      this.cachedDetailRawLines = this.buildDetailRawLines(data);
    }
    const wrapped = this.wrappedCache.get(this.cachedDetailRawLines, contentWidth);
    const total = wrapped.length;
    this.detailTotalLines = total;
    const maxOffset = Math.max(0, total - this.visibleRows);
    if (this.scrollOffset > maxOffset) this.scrollOffset = maxOffset;
    const start = Math.min(this.scrollOffset, maxOffset);
    const end = Math.min(total, start + this.visibleRows);
    const body: string[] = [];
    if (detail.status === "error" && detail.message !== undefined) {
      body.push(theme.fg("warning", detail.message));
    }
    const progressLines = this.progressLines(data);
    if (progressLines.length > 0) body.push(...progressLines, "");
    if (start > 0) body.push(muted(`… ${start} lines above`));
    for (let index = start; index < end; index += 1) {
      const line = wrapped[index];
      if (line !== undefined) body.push(line);
    }
    const below = total - end;
    if (below > 0) body.push(muted(`… ${below} lines below`));
    const range = total === 0 ? "0-0 of 0" : `${start + 1}-${end} of ${total}`;
    body.push(muted(`Lines ${range} · ↑↓ scroll · PgUp/PgDn page · ←/b projects · Esc close`));
    return body;
  }

  /** Live dream progress card: stage, model, counts, error and report path. */
  private progressLines(data: DreamViewProjectData): string[] {
    const progress = data.progress;
    const running = this.options.isDreamRunning?.() === true;
    if (progress === undefined && !running) return [];
    const theme = this.options.theme;
    const muted = (text: string): string => theme.fg("muted", text);
    const lines: string[] = [];
    const outcome = progress?.outcome ?? (running ? "running" : "idle");
    const stageLabel =
      progress?.stage === undefined
        ? undefined
        : ((STAGE_LABELS as Readonly<Record<string, string>>)[progress.stage] ?? progress.stage);
    const header = [`dream ${outcome}`];
    if (stageLabel !== undefined) header.push(stageLabel);
    if (running && outcome !== "running") header.push("running");
    lines.push(theme.fg(outcome === "running" ? "accent" : "toolTitle", header.join(" · ")));
    const parts = progressParts(progress);
    if (parts.length > 0) lines.push(muted(parts.join(" · ")));
    if (progress?.error !== undefined && progress.error !== "") {
      lines.push(theme.fg("warning", `error ${progress.error}`));
    }
    if (progress?.reportPath !== undefined && progress.reportPath !== "") {
      lines.push(muted(`report ${progress.reportPath}`));
    }
    return lines;
  }

  private buildDetailRawLines(data: DreamViewProjectData): string[] {
    const theme = this.options.theme;
    const muted = (text: string): string => theme.fg("muted", text);
    const lines: string[] = [];
    const keys = data.projectKeys.length > 0 ? data.projectKeys.join(", ") : data.name;
    lines.push(theme.fg("toolTitle", `Project: ${keys}`));
    lines.push(muted(`Directory: ${data.directory}`));
    const conversations =
      data.conversations.length === 0
        ? "none"
        : data.conversations
            .map((entry) => `#${entry.id} (${entry.entryCount} entries)`)
            .join(", ");
    lines.push(muted(`Conversations: ${conversations}`));
    if (data.documents.length > 0) {
      lines.push(
        muted(`Documents: ${data.documents.map((doc) => `${doc.kind} #${doc.id}`).join(", ")}`),
      );
    }
    lines.push("");
    lines.push(theme.fg("toolTitle", `Checkpoints (${data.checkpoints.length})`));
    if (data.checkpoints.length === 0) lines.push(muted("No checkpoints recorded."));
    for (const checkpoint of data.checkpoints) {
      if (checkpoint.error !== undefined) {
        lines.push(theme.fg("warning", `- ${checkpoint.projectKey}: ${checkpoint.error}`));
        continue;
      }
      const parts: string[] = [];
      if (checkpoint.rounds !== undefined) parts.push(`rounds ${checkpoint.rounds}`);
      if (checkpoint.lastSuccessAt !== undefined) {
        parts.push(
          `last success ${formatDate(checkpoint.lastSuccessAt) ?? checkpoint.lastSuccessAt}`,
        );
      }
      if (checkpoint.lastScanned !== undefined) parts.push(`scanned ${checkpoint.lastScanned}`);
      if (checkpoint.pendingArchive !== undefined) {
        parts.push(`pendingArchive ${checkpoint.pendingArchive}`);
      }
      if (checkpoint.updatedAt !== undefined) {
        parts.push(`updated ${formatDate(checkpoint.updatedAt) ?? checkpoint.updatedAt}`);
      }
      const suffix = parts.length === 0 ? "" : `: ${parts.join(" · ")}`;
      lines.push(`- ${checkpoint.projectKey}${suffix}`);
    }
    lines.push("");
    lines.push(theme.fg("toolTitle", `Entries (${data.entries.length})`));
    if (data.entries.length === 0) lines.push(muted("No conversation entries."));
    for (const entry of data.entries) {
      const date = entry.date === undefined ? "" : ` · ${entry.date}`;
      lines.push(theme.fg("toolTitle", `#${entry.id} ${entry.kind}${date}`));
      for (const textLine of entry.text.split("\n")) lines.push(textLine);
      lines.push("");
    }
    return lines;
  }

  private windowRange(
    count: number,
    index: number,
    visibleRows: number,
  ): { start: number; end: number } {
    if (count <= visibleRows) return { start: 0, end: count };
    const maxStart = count - visibleRows;
    const start = Math.max(0, Math.min(index - Math.floor(visibleRows / 2), maxStart));
    return { start, end: start + visibleRows };
  }

  private requestRender(): void {
    this.options.requestRender?.();
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.options.done();
  }

  private pad(text: string, width: number): string {
    return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
  }
}

function pendingText(progress: DreamViewProgress): string {
  const total = progress.pending ?? 0;
  if (progress.pendingShared === undefined && progress.pendingLocal === undefined) {
    return `pending ${total}`;
  }
  return `pending ${total} (shared ${progress.pendingShared ?? 0} · local ${progress.pendingLocal ?? 0})`;
}
/** Compact one-line summary of the runtime progress counts. */
function progressParts(progress: DreamViewProgress | undefined): string[] {
  if (progress === undefined) return [];
  const parts: string[] = [];
  if (progress.model !== undefined && progress.model !== "") parts.push(`model ${progress.model}`);
  if (progress.scanned !== undefined || progress.total !== undefined) {
    parts.push(`records ${progress.scanned ?? 0}/${progress.total ?? 0}`);
  }
  if (progress.pending !== undefined) parts.push(pendingText(progress));
  const candidates: string[] = [];
  if (progress.queued !== undefined) candidates.push(`queued ${progress.queued}`);
  if (progress.duplicates !== undefined) candidates.push(`duplicates ${progress.duplicates}`);
  if (progress.quarantined !== undefined) candidates.push(`quarantined ${progress.quarantined}`);
  if (progress.skipped !== undefined) candidates.push(`skipped ${progress.skipped}`);
  if (progress.refusedCollision !== undefined) {
    candidates.push(`refusedCollision ${progress.refusedCollision}`);
  }
  if (candidates.length > 0) parts.push(`candidates ${candidates.join(" · ")}`);
  if (progress.updatedAt !== undefined) {
    parts.push(`updated ${formatDate(progress.updatedAt) ?? progress.updatedAt}`);
  }
  return parts;
}
