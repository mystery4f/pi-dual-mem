/**
 * Pending panel state transitions without rendering: cursor and list scroll,
 * detail view and detail scroll bounds, filter editing, reject-reason flow,
 * marks and overrides, refresh status, action results and completion.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { PendingPanelState } from "../../src/ui/pending-panel-state.js";

function makeState(): PendingPanelState {
  return new PendingPanelState();
}

describe("PendingPanelState cursor and list scroll", () => {
  it("starts in the list at the top with an optional initial cursor", () => {
    const state = makeState();
    expect(state).toMatchObject({
      cursorKey: undefined,
      listScrollStart: 0,
      centerCursor: true,
      manualScroll: false,
      viewMode: "list",
      detailCardKey: undefined,
      detailScroll: 0,
      finished: false,
      busy: false,
      refreshInFlight: false,
      refreshError: undefined,
      result: undefined,
      resultOk: false,
      notice: undefined,
      rejectFlow: undefined,
      filterQuery: "",
      filterDraft: "",
      filterInput: false,
    });
    expect(state.selectedIds).toEqual([]);
    state.setInitialCursor("single:a");
    expect(state.cursorKey).toBe("single:a");
  });

  it("moves the cursor with wrap-around and re-centres the list", () => {
    const state = makeState();
    state.setInitialCursor("a");
    state.scrollListBy(2, 4);
    expect(state.moveCursor(1, ["a", "b", "c"])).toBe(true);
    expect(state.cursorKey).toBe("b");
    expect(state.centerCursor).toBe(true);
    expect(state.manualScroll).toBe(false);

    state.moveCursor(-1, ["a", "b", "c"]);
    expect(state.cursorKey).toBe("a");
    state.moveCursor(-1, ["a", "b", "c"]);
    expect(state.cursorKey).toBe("c");
    expect(state.moveCursor(1, [])).toBe(false);
  });

  it("focuses a clicked card without re-centring it", () => {
    const state = makeState();
    state.setInitialCursor("a");
    state.focusCard("b");
    expect(state.cursorKey).toBe("b");
    expect(state.manualScroll).toBe(false);
    expect(state.centerCursor).toBe(false);
  });

  it("clamps manual list scrolling and marks manual mode", () => {
    const state = makeState();
    expect(state.scrollListBy(1, 0)).toBe(false);
    expect(state.scrollListBy(0, 4)).toBe(false);

    expect(state.scrollListBy(2, 4)).toBe(true);
    expect(state).toMatchObject({
      listScrollStart: 2,
      manualScroll: true,
      centerCursor: false,
    });
    state.scrollListBy(10, 4);
    expect(state.listScrollStart).toBe(3);
    state.scrollListBy(-10, 4);
    expect(state.listScrollStart).toBe(0);
  });

  it("applies the window result back to the scroll state", () => {
    const state = makeState();
    state.applyListWindow(4, false);
    expect(state.listScrollStart).toBe(4);
    expect(state.centerCursor).toBe(false);
  });

  it("clamps the cursor to the available keys and resets scroll when it moves", () => {
    const state = makeState();
    state.setInitialCursor("b");
    state.scrollListBy(2, 5);
    state.clampCursorToAvailable(["a", "b", "c"]);
    expect(state).toMatchObject({
      cursorKey: "b",
      listScrollStart: 2,
      manualScroll: true,
      centerCursor: false,
    });

    state.clampCursorToAvailable(["a", "c"]);
    expect(state).toMatchObject({
      cursorKey: "a",
      listScrollStart: 0,
      manualScroll: false,
      centerCursor: true,
    });
  });

  it("synchronises the cursor after source refresh with an index fallback", () => {
    const state = makeState();
    state.setInitialCursor("gone");
    state.scrollListBy(3, 6);
    state.syncCursor(["a", "b", "c"], 4);
    expect(state.cursorKey).toBe("c");
    expect(state).toMatchObject({
      listScrollStart: 2,
      manualScroll: false,
      centerCursor: true,
    });

    state.applyListWindow(1, false);
    state.setInitialCursor("b");
    state.syncCursor(["a", "b", "c"], 0);
    expect(state.cursorKey).toBe("b");
    expect(state.listScrollStart).toBe(1);
    expect(state.centerCursor).toBe(false);

    state.syncCursor([], 2);
    expect(state).toMatchObject({
      cursorKey: undefined,
      listScrollStart: 0,
      manualScroll: false,
      centerCursor: true,
    });
  });
});

describe("PendingPanelState detail view and scrolling", () => {
  it("opens a detail card, clears the notice and resets detail scroll", () => {
    const state = makeState();
    state.openFilterEdit();
    state.markDetailUnavailable("missing");
    expect(state.notice).toContain("missing");
    state.openDetail("single:a");
    expect(state).toMatchObject({
      viewMode: "detail",
      detailCardKey: "single:a",
      detailScroll: 0,
      notice: undefined,
    });

    state.applyDetailWindow(12);
    state.backToList();
    expect(state).toMatchObject({
      viewMode: "list",
      detailCardKey: undefined,
      detailScroll: 0,
    });
  });

  it("uses the shared bounded detail scroll helpers", () => {
    const state = makeState();
    expect(state.scrollDetailBy(1, 20, 8)).toBe(true);
    expect(state.detailScroll).toBe(1);
    expect(state.scrollDetailBy(-1, 20, 8)).toBe(true);
    expect(state.detailScroll).toBe(0);
    expect(state.scrollDetailBy(-1, 20, 8)).toBe(false);

    expect(state.scrollDetailBy(500, 400, 1)).toBe(true);
    expect(state.detailScroll).toBe(200);

    expect(state.scrollDetailTo(Number.POSITIVE_INFINITY, 20, 8)).toBe(true);
    expect(state.detailScroll).toBe(12);
    expect(state.scrollDetailTo(Number.POSITIVE_INFINITY, 20, 8)).toBe(false);
    expect(state.scrollDetailTo(-5, 20, 8)).toBe(true);
    expect(state.detailScroll).toBe(0);
  });

  it("clamps detail scroll after a source refresh shrinks the body", () => {
    const state = makeState();
    state.applyDetailWindow(15);
    state.clampDetailScroll(20, 8);
    expect(state.detailScroll).toBe(12);
    state.clampDetailScroll(10, 8);
    expect(state.detailScroll).toBe(2);
    state.clampDetailScroll(4, 8);
    expect(state.detailScroll).toBe(0);
  });
});

describe("PendingPanelState filter editing", () => {
  it("opens the filter editor from the committed query and clears notices", () => {
    const state = makeState();
    state.markDetailUnavailable("gone");
    state.openFilterEdit();
    expect(state).toMatchObject({
      filterInput: true,
      filterDraft: "",
      filterDraftBackup: "",
      notice: undefined,
    });
    state.appendFilterDraft("alpha");
    expect(state.filterQuery).toBe("alpha");
    state.confirmFilterEdit();
    expect(state).toMatchObject({
      filterInput: false,
      filterQuery: "alpha",
      filterDraft: "alpha",
    });

    state.openFilterEdit();
    state.appendFilterDraft(" beta");
    expect(state.filterDraft).toBe("alpha beta");
    state.cancelFilterEdit();
    expect(state).toMatchObject({
      filterInput: false,
      filterQuery: "alpha",
      filterDraft: "alpha",
      filterDraftBackup: "alpha",
    });
  });

  it("edits the draft in place, clips at 120 characters and supports backspace and clear", () => {
    const state = makeState();
    state.openFilterEdit();
    state.appendFilterDraft("x".repeat(130));
    expect(state.filterDraft).toHaveLength(120);
    expect(state.filterQuery).toHaveLength(120);

    state.backspaceFilterDraft();
    expect(state.filterDraft).toHaveLength(119);
    expect(state.filterQuery).toHaveLength(119);

    state.clearFilterDraft();
    expect(state).toMatchObject({ filterInput: true, filterDraft: "", filterQuery: "" });
    state.appendFilterDraft("kept");
    state.clearFilter();
    expect(state).toMatchObject({
      filterInput: false,
      filterDraft: "",
      filterDraftBackup: "",
      filterQuery: "",
    });
  });
});

describe("PendingPanelState reject flow", () => {
  it("moves from code selection to note entry and submits the rejection", () => {
    const state = makeState();
    state.startRejectFlow("single:a", true);
    expect(state.rejectFlow).toEqual({
      cardKey: "single:a",
      step: "code",
      fromDetail: true,
      note: "",
    });
    expect(state.appendRejectNote("ignored")).toBe(false);
    expect(state.backspaceRejectNote()).toBe(false);
    expect(state.chooseRejectCode("not-worth")).toBe(true);
    expect(state.rejectFlow).toMatchObject({
      step: "note",
      code: "not-worth",
      note: "",
    });

    expect(state.appendRejectNote("not useful")).toBe(true);
    expect(state.backspaceRejectNote()).toBe(true);
    expect(state.rejectFlow?.note).toBe("not usefu");
    state.appendRejectNote("l");
    expect(state.submitRejectFlow()).toEqual({
      flow: {
        cardKey: "single:a",
        step: "note",
        code: "not-worth",
        fromDetail: true,
        note: "not useful",
      },
      rejection: { code: "not-worth", note: "not useful" },
    });
    expect(state.rejectFlow).toBeUndefined();
    expect(state.submitRejectFlow()).toBeUndefined();
  });

  it("trims notes, omits empty notes, clips at 200 characters and skips or cancels", () => {
    const state = makeState();
    state.startRejectFlow("bundle:b", false);
    expect(state.skipRejectFlow()).toEqual({
      cardKey: "bundle:b",
      step: "code",
      fromDetail: false,
      note: "",
    });
    expect(state.rejectFlow).toBeUndefined();
    expect(state.skipRejectFlow()).toBeUndefined();

    state.startRejectFlow("bundle:b", false);
    expect(state.cancelRejectFlow()).toBe(true);
    expect(state.cancelRejectFlow()).toBe(false);

    state.startRejectFlow("bundle:b", false);
    expect(state.chooseRejectCode("duplicate")).toBe(true);
    state.appendRejectNote("   spaced note   ");
    expect(state.submitRejectFlow()).toEqual({
      flow: {
        cardKey: "bundle:b",
        step: "note",
        code: "duplicate",
        fromDetail: false,
        note: "   spaced note   ",
      },
      rejection: { code: "duplicate", note: "spaced note" },
    });

    state.startRejectFlow("bundle:b", false);
    state.chooseRejectCode("other");
    state.appendRejectNote("   ");
    expect(state.submitRejectFlow()?.rejection).toEqual({ code: "other" });

    state.startRejectFlow("bundle:b", false);
    state.chooseRejectCode("duplicate");
    state.appendRejectNote("y".repeat(250));
    expect(state.rejectFlow?.note).toHaveLength(200);
  });
});

describe("PendingPanelState marks, overrides and source pruning", () => {
  it("toggles marks and whole visible selections", () => {
    const state = makeState();
    state.toggleMark("a");
    state.toggleMark("b");
    expect(state.selectedIds).toEqual(["a", "b"]);
    expect(state.isChecked("a")).toBe(true);
    state.toggleMark("a");
    expect(state.selectedIds).toEqual(["b"]);

    state.toggleAll(["b", "c"]);
    expect(state.selectedIds).toEqual(["b", "c"]);
    state.toggleAll(["b", "c"]);
    expect(state.selectedIds).toEqual([]);
    state.toggleAll([]);
    expect(state.selectedIds).toEqual([]);
  });

  it("records action successes and failures against overrides and marks", () => {
    const state = makeState();
    state.toggleMark("a");
    state.recordFailure("a", { state: "error", detail: "failed", revision: "r1" });
    expect(state.overrideFor("a")).toEqual({
      state: "error",
      detail: "failed",
      revision: "r1",
    });
    expect(state.isChecked("a")).toBe(true);

    state.recordSuccess("a");
    expect(state.overrideFor("a")).toBeUndefined();
    expect(state.isChecked("a")).toBe(false);
  });

  it("prunes stale marks and overrides during a source sync", () => {
    const state = makeState();
    state.toggleMark("keep");
    state.toggleMark("gone");
    state.recordFailure("same", { state: "error", detail: "still matches", revision: "r1" });
    state.recordFailure("changed", { state: "error", detail: "old", revision: "r1" });
    state.recordFailure("removed", { state: "error", detail: "gone", revision: "r1" });

    state.pruneSelections([
      { id: "keep", revision: "r1" },
      { id: "same", revision: "r1" },
      { id: "changed", revision: "r2" },
    ]);

    expect(state.selectedIds).toEqual(["keep"]);
    expect(state.overrideFor("same")).toEqual({
      state: "error",
      detail: "still matches",
      revision: "r1",
    });
    expect(state.overrideFor("changed")).toBeUndefined();
    expect(state.overrideFor("removed")).toBeUndefined();
  });
});

describe("PendingPanelState refresh, results and completion", () => {
  it("tracks busy and refresh transitions with a prefixed failure message", () => {
    const state = makeState();
    state.beginBusy();
    expect(state.busy).toBe(true);
    state.endBusy();
    expect(state.busy).toBe(false);

    state.beginRefresh();
    expect(state.refreshInFlight).toBe(true);
    state.refreshFailed("boom");
    expect(state.refreshError).toBe("Refresh failed: boom");
    state.endRefresh();
    expect(state.refreshInFlight).toBe(false);

    state.beginRefresh();
    state.refreshSucceeded();
    expect(state.refreshError).toBeUndefined();
    state.endRefresh();
  });

  it("records single and batch outcomes with matching ok state", () => {
    const state = makeState();
    state.setResult("blocked", false);
    expect(state).toMatchObject({ result: "blocked", resultOk: false });

    state.reportOutcomes([{ id: "a", outcome: { ok: true, message: "Confirmed a" } }]);
    expect(state.result).toBe("Confirmed a");
    expect(state.resultOk).toBe(true);

    state.reportOutcomes([
      { id: "a", outcome: { ok: true, message: "Confirmed a" } },
      { id: "b", outcome: { ok: false, message: "Rejected b" } },
    ]);
    expect(state.result).toBe("a: Confirmed a | b: Rejected b");
    expect(state.resultOk).toBe(false);
  });

  it("marks a missing detail card as unavailable and finishes once", () => {
    const state = makeState();
    state.openDetail("single:a");
    state.applyDetailWindow(5);
    state.markDetailUnavailable("a");
    expect(state).toMatchObject({
      notice: "Review item a is no longer available.",
      viewMode: "list",
      detailCardKey: undefined,
      detailScroll: 0,
    });

    expect(state.markFinished()).toBe(true);
    expect(state.finished).toBe(true);
    expect(state.markFinished()).toBe(false);
  });
});
