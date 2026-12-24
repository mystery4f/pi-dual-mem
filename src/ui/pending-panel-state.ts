/**
 * Headless interaction state for the pending review panel: cursor and list
 * scroll state, list/detail view mode, detail scroll, list filter editor,
 * multi-select marks, action overrides, reject-reason flow, refresh status,
 * action results and completion. Rendering and key-to-command mapping stay in
 * pending-panel.ts, which delegates every state transition here.
 *
 * The model is pure of the pi TUI, themes, timers and I/O: transitions take
 * plain card keys, counts or already-cleaned text and return whether they
 * changed state. Detail scroll bounds come from the shared list-detail-scroll
 * model per ADR-0084.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { PendingBundleState } from "../pending-bundles.js";
import type { PendingActionResult } from "../pending-review.js";
import type { RejectionCode, RejectionInput } from "../review-store.js";
import {
  scrollDetailBy as applyDetailScroll,
  scrollDetailTo as applyDetailScrollTo,
} from "./list-detail-scroll.js";

export type PendingPanelViewMode = "list" | "detail";

export interface CardOverride {
  readonly state: PendingBundleState;
  readonly detail?: string;
  readonly revision?: string;
}

export interface PendingRejectFlow {
  readonly cardKey: string;
  readonly step: "code" | "note";
  readonly code?: RejectionCode;
  readonly fromDetail: boolean;
  readonly note: string;
}

export interface PendingRejectSubmission {
  readonly flow: PendingRejectFlow;
  readonly rejection: RejectionInput;
}

export interface PendingOutcomeEntry {
  readonly id: string;
  readonly outcome: PendingActionResult;
}

export interface PendingLiveCard {
  readonly id: string;
  readonly revision?: string;
}

export class PendingPanelState {
  private cursorKeyValue: string | undefined;
  private listScrollStartValue = 0;
  private centerCursorValue = true;
  private manualScrollValue = false;

  private viewModeValue: PendingPanelViewMode = "list";
  private detailCardKeyValue: string | undefined;
  private detailScrollValue = 0;

  private finishedValue = false;
  private busyValue = false;
  private refreshInFlightValue = false;
  private refreshErrorValue: string | undefined;
  private resultValue: string | undefined;
  private resultOkValue = false;
  private noticeValue: string | undefined;

  private rejectFlowValue: PendingRejectFlow | undefined;
  private filterQueryValue = "";
  private filterDraftValue = "";
  private filterDraftBackupValue = "";
  private filterInputValue = false;

  private readonly checkedIds = new Set<string>();
  private readonly overrides = new Map<string, CardOverride>();

  get cursorKey(): string | undefined {
    return this.cursorKeyValue;
  }

  get listScrollStart(): number {
    return this.listScrollStartValue;
  }

  get centerCursor(): boolean {
    return this.centerCursorValue;
  }

  get manualScroll(): boolean {
    return this.manualScrollValue;
  }

  get viewMode(): PendingPanelViewMode {
    return this.viewModeValue;
  }

  get detailCardKey(): string | undefined {
    return this.detailCardKeyValue;
  }

  get detailScroll(): number {
    return this.detailScrollValue;
  }

  get finished(): boolean {
    return this.finishedValue;
  }

  get busy(): boolean {
    return this.busyValue;
  }

  get refreshInFlight(): boolean {
    return this.refreshInFlightValue;
  }

  get refreshError(): string | undefined {
    return this.refreshErrorValue;
  }

  get result(): string | undefined {
    return this.resultValue;
  }

  get resultOk(): boolean {
    return this.resultOkValue;
  }

  get notice(): string | undefined {
    return this.noticeValue;
  }

  get rejectFlow(): PendingRejectFlow | undefined {
    return this.rejectFlowValue;
  }

  get filterQuery(): string {
    return this.filterQueryValue;
  }

  get filterDraft(): string {
    return this.filterDraftValue;
  }

  get filterDraftBackup(): string {
    return this.filterDraftBackupValue;
  }

  get filterInput(): boolean {
    return this.filterInputValue;
  }

  get checked(): ReadonlySet<string> {
    return this.checkedIds;
  }

  get selectedIds(): string[] {
    return [...this.checkedIds];
  }

  setInitialCursor(cardKey: string | undefined): void {
    this.cursorKeyValue = cardKey;
  }

  moveCursor(delta: number, cardKeys: readonly string[]): boolean {
    if (cardKeys.length === 0) return false;
    const current = this.cursorKeyValue === undefined ? -1 : cardKeys.indexOf(this.cursorKeyValue);
    const start = Math.max(current, 0);
    const next = (start + delta + cardKeys.length) % cardKeys.length;
    const cardKey = cardKeys[next];
    if (cardKey === undefined) return false;
    this.cursorKeyValue = cardKey;
    this.centerCursorValue = true;
    this.manualScrollValue = false;
    return true;
  }

  focusCard(cardKey: string): void {
    this.cursorKeyValue = cardKey;
    this.manualScrollValue = false;
    this.centerCursorValue = false;
  }

  clampCursorToAvailable(cardKeys: readonly string[]): void {
    if (this.cursorKeyValue !== undefined && cardKeys.includes(this.cursorKeyValue)) return;
    this.cursorKeyValue = cardKeys[0];
    this.listScrollStartValue = 0;
    this.manualScrollValue = false;
    this.centerCursorValue = true;
  }

  syncCursor(cardKeys: readonly string[], oldIndex: number): void {
    if (cardKeys.length === 0) {
      this.cursorKeyValue = undefined;
      this.listScrollStartValue = 0;
      this.manualScrollValue = false;
      this.centerCursorValue = true;
      return;
    }
    if (this.cursorKeyValue === undefined || !cardKeys.includes(this.cursorKeyValue)) {
      const next = cardKeys[Math.min(oldIndex, cardKeys.length - 1)] ?? cardKeys[0];
      this.cursorKeyValue = next;
      this.manualScrollValue = false;
      this.centerCursorValue = true;
    }
    this.listScrollStartValue = Math.max(
      0,
      Math.min(this.listScrollStartValue, Math.max(0, cardKeys.length - 1)),
    );
  }

  scrollListBy(delta: number, cardCount: number): boolean {
    if (cardCount <= 0 || delta === 0) return false;
    const maxStart = Math.max(0, cardCount - 1);
    const next = Math.max(0, Math.min(this.listScrollStartValue + delta, maxStart));
    this.manualScrollValue = true;
    this.centerCursorValue = false;
    if (next !== this.listScrollStartValue) this.listScrollStartValue = next;
    return true;
  }

  applyListWindow(listScrollStart: number, centerCursor: boolean): void {
    this.listScrollStartValue = listScrollStart;
    this.centerCursorValue = centerCursor;
  }

  openDetail(cardKey: string): void {
    this.viewModeValue = "detail";
    this.detailCardKeyValue = cardKey;
    this.detailScrollValue = 0;
    this.noticeValue = undefined;
  }

  backToList(): void {
    this.viewModeValue = "list";
    this.detailCardKeyValue = undefined;
    this.detailScrollValue = 0;
  }

  applyDetailWindow(detailScroll: number): void {
    this.detailScrollValue = detailScroll;
  }

  clampDetailScroll(totalLines: number, visibleLines: number): void {
    this.detailScrollValue = applyDetailScrollTo(totalLines, visibleLines, this.detailScrollValue);
  }

  scrollDetailBy(delta: number, totalLines: number, visibleLines: number): boolean {
    const next = applyDetailScroll(this.detailScrollValue, totalLines, visibleLines, delta);
    if (next === this.detailScrollValue) return false;
    this.detailScrollValue = next;
    return true;
  }

  scrollDetailTo(position: number, totalLines: number, visibleLines: number): boolean {
    const next = applyDetailScrollTo(totalLines, visibleLines, position);
    if (next === this.detailScrollValue) return false;
    this.detailScrollValue = next;
    return true;
  }

  openFilterEdit(): void {
    this.filterInputValue = true;
    this.filterDraftValue = this.filterQueryValue;
    this.filterDraftBackupValue = this.filterQueryValue;
    this.noticeValue = undefined;
  }

  cancelFilterEdit(): void {
    this.filterQueryValue = this.filterDraftBackupValue;
    this.filterDraftValue = this.filterDraftBackupValue;
    this.filterInputValue = false;
  }

  confirmFilterEdit(): void {
    this.filterQueryValue = this.filterDraftValue;
    this.filterInputValue = false;
  }

  clearFilterDraft(): void {
    this.filterDraftValue = "";
    this.filterQueryValue = "";
  }

  backspaceFilterDraft(): void {
    this.filterDraftValue = Array.from(this.filterDraftValue).slice(0, -1).join("");
    this.filterQueryValue = this.filterDraftValue;
  }

  appendFilterDraft(text: string): void {
    this.filterDraftValue = Array.from(this.filterDraftValue + text)
      .slice(0, 120)
      .join("");
    this.filterQueryValue = this.filterDraftValue;
  }

  clearFilter(): void {
    this.filterQueryValue = "";
    this.filterDraftValue = "";
    this.filterDraftBackupValue = "";
    this.filterInputValue = false;
  }

  startRejectFlow(cardKey: string, fromDetail: boolean): void {
    this.rejectFlowValue = { cardKey, step: "code", fromDetail, note: "" };
  }

  chooseRejectCode(code: RejectionCode): boolean {
    const flow = this.rejectFlowValue;
    if (flow === undefined || flow.step !== "code") return false;
    this.rejectFlowValue = { ...flow, step: "note", code, note: "" };
    return true;
  }

  cancelRejectFlow(): boolean {
    if (this.rejectFlowValue === undefined) return false;
    this.rejectFlowValue = undefined;
    return true;
  }

  skipRejectFlow(): PendingRejectFlow | undefined {
    const flow = this.rejectFlowValue;
    this.rejectFlowValue = undefined;
    return flow;
  }

  appendRejectNote(text: string): boolean {
    const flow = this.rejectFlowValue;
    if (flow === undefined || flow.step !== "note" || text === "") return false;
    const note = Array.from(flow.note + text)
      .slice(0, 200)
      .join("");
    this.rejectFlowValue = { ...flow, note };
    return true;
  }

  backspaceRejectNote(): boolean {
    const flow = this.rejectFlowValue;
    if (flow === undefined || flow.step !== "note") return false;
    const note = Array.from(flow.note).slice(0, -1).join("");
    this.rejectFlowValue = { ...flow, note };
    return true;
  }

  submitRejectFlow(): PendingRejectSubmission | undefined {
    const flow = this.rejectFlowValue;
    if (flow === undefined) return undefined;
    this.rejectFlowValue = undefined;
    let rejection: RejectionInput = {};
    if (flow.step === "note") {
      const note = flow.note.trim();
      rejection = {
        ...(flow.code === undefined ? {} : { code: flow.code }),
        ...(note === "" ? {} : { note }),
      };
    }
    return { flow, rejection };
  }

  toggleMark(id: string): void {
    if (this.checkedIds.has(id)) this.checkedIds.delete(id);
    else this.checkedIds.add(id);
  }

  toggleAll(ids: readonly string[]): void {
    if (ids.length === 0) return;
    if (ids.every((id) => this.checkedIds.has(id))) {
      for (const id of ids) this.checkedIds.delete(id);
    } else {
      for (const id of ids) this.checkedIds.add(id);
    }
  }

  isChecked(id: string): boolean {
    return this.checkedIds.has(id);
  }

  recordSuccess(id: string): void {
    this.overrides.delete(id);
    this.checkedIds.delete(id);
  }

  recordFailure(id: string, override: CardOverride): void {
    this.overrides.set(id, override);
  }

  overrideFor(id: string): CardOverride | undefined {
    return this.overrides.get(id);
  }

  pruneSelections(live: readonly PendingLiveCard[]): void {
    const liveIds = new Set(live.map((card) => card.id));
    for (const id of [...this.checkedIds]) {
      if (!liveIds.has(id)) this.checkedIds.delete(id);
    }
    for (const [id, override] of [...this.overrides]) {
      const liveCard = live.find((card) => card.id === id);
      if (liveCard === undefined || override.revision !== liveCard.revision) {
        this.overrides.delete(id);
      }
    }
  }

  beginBusy(): void {
    this.busyValue = true;
  }

  endBusy(): void {
    this.busyValue = false;
  }

  beginRefresh(): void {
    this.refreshInFlightValue = true;
  }

  refreshSucceeded(): void {
    this.refreshErrorValue = undefined;
  }

  refreshFailed(message: string): void {
    this.refreshErrorValue = `Refresh failed: ${message}`;
  }

  endRefresh(): void {
    this.refreshInFlightValue = false;
  }

  setResult(message: string, ok: boolean): void {
    this.resultValue = message;
    this.resultOkValue = ok;
  }

  reportOutcomes(outcomes: readonly PendingOutcomeEntry[]): void {
    if (outcomes.length === 1 && outcomes[0] !== undefined) {
      this.resultValue = outcomes[0].outcome.message;
      this.resultOkValue = outcomes[0].outcome.ok;
      return;
    }
    this.resultOkValue = outcomes.every((entry) => entry.outcome.ok);
    this.resultValue = outcomes.map((entry) => `${entry.id}: ${entry.outcome.message}`).join(" | ");
  }

  markDetailUnavailable(missingId: string): void {
    this.noticeValue = `Review item ${missingId} is no longer available.`;
    this.viewModeValue = "list";
    this.detailCardKeyValue = undefined;
    this.detailScrollValue = 0;
  }

  markFinished(): boolean {
    if (this.finishedValue) return false;
    this.finishedValue = true;
    return true;
  }
}
