/**
 * Dream-cycle pure helpers: deterministic findings, recent user messages,
 * prompt budget and strict model output validation.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  buildDreamPrompt,
  collectDreamRecentUserMessages,
  computeDeterministicFindings,
  createPiDreamProvider,
  DREAM_MAX_PROMPT_CHARS,
  type DreamEntrySnapshot,
  type DreamLibrarySnapshot,
  validateDreamOutput,
} from "../../src/dream.js";

function entry(overrides: Partial<DreamEntrySnapshot> = {}): DreamEntrySnapshot {
  return {
    location: "self",
    label: "self",
    name: "pnpm",
    description: "use pnpm",
    category: "convention",
    body: "use pnpm for installs",
    provenance: "manual",
    injections: 3,
    reads: 2,
    lists: 1,
    ...overrides,
  };
}

function library(overrides: Partial<DreamLibrarySnapshot> = {}): DreamLibrarySnapshot {
  return {
    location: "self",
    label: "self",
    indexUsage: 120,
    indexLimit: 4000,
    entries: [entry()],
    ...overrides,
  };
}

const validationOptions = {
  activeDomains: ["pi-plugin"],
  definedDomains: ["pi-plugin"],
  libraries: [library()],
};

describe("dream deterministic findings", () => {
  it("reports duplicates, never-used entries, stale entries and over-budget indexes", () => {
    const now = new Date("2026-12-17T00:00:00.000Z");
    const libraries: DreamLibrarySnapshot[] = [
      library({
        location: "global",
        label: "global",
        indexUsage: 3600,
        indexLimit: 4000,
        entries: [
          entry({
            location: "global",
            label: "global",
            name: "PNPM",
            injections: 5,
            reads: 0,
            lists: 0,
            lastUsedAt: "2026-10-01T00:00:00.000Z",
          }),
        ],
      }),
      library({
        location: "self",
        label: "self",
        entries: [
          entry({
            name: "pnpm",
            injections: 2,
            reads: 1,
            lists: 1,
            lastUsedAt: "2026-12-15T00:00:00.000Z",
          }),
        ],
      }),
    ];

    const findings = computeDeterministicFindings(libraries, now);
    expect(findings.duplicates).toEqual(['duplicate name "pnpm" in global: PNPM, self: pnpm']);
    expect(findings.neverUsed).toEqual(["global: PNPM (injections=5, reads=0, lists=0)"]);
    expect(findings.stale).toEqual(["global: PNPM (lastUsedAt=2026-10-01T00:00:00.000Z)"]);
    expect(findings.overBudget).toEqual(["global: index 3600/4000 characters (90%)"]);
  });
});

describe("dream recent user messages", () => {
  it("keeps only recent user text within count and character caps in chronological order", () => {
    const branch = [
      { type: "message", message: { role: "user", content: "first" } },
      { type: "message", message: { role: "assistant", content: "ignored" } },
      { type: "custom", customType: "x" },
      { type: "message", message: { role: "user", content: [{ type: "text", text: "second" }] } },
      { type: "message", message: { role: "user", content: "x".repeat(1200) } },
      { type: "message", message: { role: "user", content: "third" } },
      { type: "message", message: { role: "user", content: "fourth" } },
      { type: "message", message: { role: "user", content: "fifth" } },
      { type: "message", message: { role: "user", content: "sixth" } },
    ];

    const messages = collectDreamRecentUserMessages(branch);
    expect(messages).toHaveLength(5);
    expect(messages[0]).toHaveLength(1000);
    expect(messages.slice(1)).toEqual(["third", "fourth", "fifth", "sixth"]);
  });
});

describe("dream prompt", () => {
  it("stays within the configured budget while keeping the instructions", () => {
    const bigBody = "b".repeat(8000);
    const libraries = [
      library({
        entries: Array.from({ length: 20 }, (_, index) =>
          entry({ name: `entry-${index}`, body: bigBody }),
        ),
      }),
    ];
    const prompt = buildDreamPrompt({
      libraries,
      findings: { duplicates: [], neverUsed: [], stale: [], overBudget: [] },
      recentUserMessages: ["remember this"],
      maxChars: 500,
    });
    expect(prompt.length).toBeLessThanOrEqual(500);
    expect(prompt).toContain('"report"');
    expect(prompt).toContain("Return ONLY one JSON object");
  });

  it("defaults to the documented prompt budget", () => {
    const prompt = buildDreamPrompt({
      libraries: [library({ entries: [entry({ body: "b".repeat(30_000) })] })],
      findings: { duplicates: [], neverUsed: [], stale: [], overBudget: [] },
      recentUserMessages: [],
    });
    expect(prompt.length).toBeLessThanOrEqual(DREAM_MAX_PROMPT_CHARS);
  });
});

describe("dream output validation", () => {
  it("accepts an upsert and a delete proposal", () => {
    const result = validateDreamOutput(
      JSON.stringify({
        report: "Consolidated pnpm notes.",
        candidates: [
          {
            action: "upsert",
            scope: "global",
            category: "convention",
            name: "pnpm",
            description: "use pnpm",
            content: "Use pnpm for package installs.",
            reason: "preference repeated",
          },
          { action: "delete", scope: "domain", name: "pnpm", reason: "duplicate" },
        ],
      }),
      validationOptions,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposals).toHaveLength(2);
    expect(result.proposals[0]).toMatchObject({ action: "upsert", scope: "global", name: "pnpm" });
    expect(result.proposals[1]).toMatchObject({ action: "delete", scope: "domain", name: "pnpm" });
  });

  it("rejects extra keys, unknown domains and missing delete targets", () => {
    const base = {
      report: "report",
      candidates: [
        {
          action: "upsert",
          scope: "domain",
          domain: "pi-plugin",
          category: "convention",
          name: "ok",
          description: "d",
          content: "c",
        },
      ],
    };
    const extra = validateDreamOutput(
      JSON.stringify({ ...base, candidates: [{ ...base.candidates[0], extra: true }] }),
      validationOptions,
    );
    expect(extra.ok).toBe(false);

    const unknownDomain = validateDreamOutput(
      JSON.stringify({ ...base, candidates: [{ ...base.candidates[0], domain: "nope" }] }),
      validationOptions,
    );
    expect(unknownDomain.ok).toBe(false);

    const missingDelete = validateDreamOutput(
      JSON.stringify({
        report: "report",
        candidates: [{ action: "delete", scope: "self", name: "absent" }],
      }),
      validationOptions,
    );
    expect(missingDelete.ok).toBe(false);
  });

  it("rejects more than ten candidates", () => {
    const candidates = Array.from({ length: 11 }, (_, index) => ({
      action: "upsert",
      scope: "global",
      category: "convention",
      name: `name-${index}`,
      description: "d",
      content: "c",
    }));
    const result = validateDreamOutput(
      JSON.stringify({ report: "r", candidates }),
      validationOptions,
    );
    expect(result.ok).toBe(false);
  });
});

describe("dream model provider", () => {
  it("passes the configured thinking level as reasoning to streamSimple", async () => {
    const calls: Array<{ options?: Record<string, unknown> }> = [];
    const ctx = {
      modelRegistry: {
        find: () => ({ provider: "magpie", id: "group/free-mini" }),
        hasConfiguredAuth: () => true,
        streamSimple: (_model: unknown, _context: unknown, options: Record<string, unknown>) => {
          calls.push({ options });
          return {
            result: async () => ({ content: [{ type: "text", text: "report" }] }),
          };
        },
      },
    } as unknown as ExtensionContext;
    const provider = createPiDreamProvider(ctx, {
      provider: "magpie",
      id: "group/free-mini",
      thinking: "high",
    });
    await expect(provider.complete("prompt")).resolves.toBe("report");
    expect(calls[0]?.options).toMatchObject({ reasoning: "high", cacheRetention: "none" });
    const defaultProvider = createPiDreamProvider(ctx, {
      provider: "magpie",
      id: "group/free-mini",
    });
    await defaultProvider.complete("prompt");
    expect(calls[1]?.options).not.toHaveProperty("reasoning");
  });
  it("aborts and rejects when the model stream hangs", async () => {
    let signal: AbortSignal | undefined;
    const ctx = {
      modelRegistry: {
        find: () => ({ provider: "magpie", id: "group/free-mini" }),
        hasConfiguredAuth: () => true,
        streamSimple: (_model: unknown, _context: unknown, options: { signal?: AbortSignal }) => {
          signal = options.signal;
          return { result: () => new Promise<never>(() => {}) };
        },
      },
    } as unknown as ExtensionContext;
    const provider = createPiDreamProvider(ctx, { provider: "magpie", id: "group/free-mini" }, 20);
    await expect(provider.complete("prompt")).rejects.toThrow("timed out after 20ms");
    expect(signal?.aborted).toBe(true);
  });
});
