/**
 * Canonical entry-name normalization: one rule for dedupe, candidate
 * signatures and curation matching (ADR-0095).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { normalizeForMatch } from "../../src/curate.js";
import { normalizeDuplicateName } from "../../src/dream-duplicates.js";
import { normalizeEntryNameKey, normalizeEntryNameText } from "../../src/entry-name.js";
import { normalizeCandidateName } from "../../src/provisional-store.js";

describe("entry name normalization", () => {
  it("folds NFKC forms, case and whitespace into one canonical key", () => {
    expect(normalizeEntryNameKey("  Use   PNPM ")).toBe("use pnpm");
    expect(normalizeEntryNameKey("\uff30\uff2e\uff30\uff2d")).toBe("pnpm");
    expect(normalizeEntryNameKey("Use\u3000PNPM")).toBe("use pnpm");
    expect(normalizeEntryNameKey("  \tUse\nPNPM  ")).toBe("use pnpm");
  });

  it("keeps the whole-text variant untrimmed but otherwise identical", () => {
    expect(normalizeEntryNameText("  Use   PNPM ")).toBe(" use pnpm ");
    expect(normalizeEntryNameText("  Use   PNPM ").trim()).toBe(
      normalizeEntryNameKey("  Use   PNPM "),
    );
  });

  it("is idempotent", () => {
    const once = normalizeEntryNameKey("  Use   PNPM ");
    expect(normalizeEntryNameKey(once)).toBe(once);
    expect(normalizeEntryNameText(normalizeEntryNameText("  Use   PNPM "))).toBe(" use pnpm ");
  });

  it("makes dedupe, candidate signatures and curation agree on equality", () => {
    const left = "  Use   PNPM ";
    const right = "\uff35\uff53\uff45\u3000\uff30\uff2e\uff30\uff2d";
    expect(normalizeDuplicateName(left)).toBe(normalizeDuplicateName(right));
    expect(normalizeCandidateName(left)).toBe(normalizeCandidateName(right));
    expect(normalizeForMatch(left)).toBe(normalizeForMatch(right));
    expect(normalizeDuplicateName(left)).toBe(normalizeEntryNameKey(left));
    expect(normalizeCandidateName(left)).toBe(normalizeEntryNameKey(left));
    expect(normalizeForMatch(left)).toBe(normalizeEntryNameKey(left));
  });
});
