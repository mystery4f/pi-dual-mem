import { describe, expect, it } from "vitest";
import {
  boundCompactionSummary,
  buildModelCurationPrompt,
  collectRecentUserMessages,
  MODEL_CURATION_MAX_RECENT_USER_CHARS,
  MODEL_CURATION_MAX_RECENT_USER_MESSAGES,
  MODEL_CURATION_MAX_SUMMARY_CHARS,
  MODEL_CURATION_MAX_USER_MESSAGE_CHARS,
  validateModelCurationOutput,
} from "../../src/model-curate.js";

const context = {
  activeDomains: ["frontend"],
  definedDomains: ["frontend", "backend"],
};

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    scope: "domain",
    category: "convention",
    name: "Use pnpm",
    description: "Use pnpm for this project",
    content: "Use pnpm for this project",
    ...overrides,
  };
}

describe("model curation input bounds", () => {
  it("keeps only recent user text with count and character caps", () => {
    const branch: unknown[] = [
      {
        type: "message",
        message: { role: "user", content: "first user message" },
      },
      {
        type: "message",
        message: { role: "assistant", content: "assistant reply" },
      },
      {
        type: "message",
        message: {
          role: "user",
          content: [
            { type: "text", text: "second user message" },
            { type: "image", data: "ignored-image" },
          ],
        },
      },
      {
        type: "message",
        message: { role: "toolResult", content: "tool output" },
      },
      {
        type: "custom_message",
        customType: "other",
        content: "custom message",
      },
    ];
    const messages = collectRecentUserMessages(branch);
    expect(messages).toEqual(["first user message", "second user message"]);

    const many = Array.from(
      { length: MODEL_CURATION_MAX_RECENT_USER_MESSAGES + 2 },
      (_, index) => ({
        type: "message",
        message: { role: "user", content: `message-${index}` },
      }),
    );
    const selected = collectRecentUserMessages(many);
    expect(selected).toHaveLength(MODEL_CURATION_MAX_RECENT_USER_MESSAGES);
    expect(selected[0]).toBe("message-2");
    expect(selected.at(-1)).toBe(`message-${MODEL_CURATION_MAX_RECENT_USER_MESSAGES + 1}`);

    const long = "x".repeat(MODEL_CURATION_MAX_USER_MESSAGE_CHARS + 500);
    const longBranch = Array.from({ length: MODEL_CURATION_MAX_RECENT_USER_MESSAGES }, () => ({
      type: "message",
      message: { role: "user", content: long },
    }));
    const bounded = collectRecentUserMessages(longBranch);
    expect(bounded.join("").length).toBeLessThanOrEqual(MODEL_CURATION_MAX_RECENT_USER_CHARS);
    expect(bounded[0]?.length).toBe(MODEL_CURATION_MAX_USER_MESSAGE_CHARS);
  });

  it("bounds the summary and includes only bounded inputs in the prompt", () => {
    const summary = "s".repeat(MODEL_CURATION_MAX_SUMMARY_CHARS + 100);
    expect(boundCompactionSummary(summary).length).toBe(MODEL_CURATION_MAX_SUMMARY_CHARS);
    const prompt = buildModelCurationPrompt({
      summary: boundCompactionSummary(summary),
      recentUserMessages: ["recent user text"],
      activeDomains: ["frontend"],
    });
    expect(prompt).toContain("recent user text");
    expect(prompt).toContain("Active shared domains: frontend");
    expect(prompt.length).toBeLessThan(9_000);
  });
});

describe("model curation output validation", () => {
  it("accepts global, self-domain and active shared-domain candidates", () => {
    const raw = JSON.stringify({
      candidates: [
        candidate({ scope: "global", domain: undefined }),
        candidate({ scope: "domain", domain: undefined }),
        candidate({ scope: "domain", domain: "frontend" }),
      ],
    });
    const result = validateModelCurationOutput(raw, context);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.proposals).toHaveLength(3);
      expect(result.proposals[0]?.scope).toBe("global");
      expect(result.proposals[1]?.domain).toBeUndefined();
      expect(result.proposals[2]?.domain).toBe("frontend");
    }
  });

  it("rejects malformed JSON and invalid shapes with zero proposals", () => {
    for (const raw of [
      "not json",
      JSON.stringify([]),
      JSON.stringify({ other: [] }),
      JSON.stringify({ candidates: "nope" }),
      JSON.stringify({ candidates: [], extra: true }),
      JSON.stringify({ candidates: [{ ...candidate(), extra: true }] }),
      JSON.stringify({ candidates: [candidate({ scope: "project" })] }),
      JSON.stringify({ candidates: [candidate({ scope: "global", domain: "frontend" })] }),
      JSON.stringify({ candidates: [candidate({ scope: "domain", domain: "backend" })] }),
      JSON.stringify({ candidates: [candidate({ scope: "domain", domain: "unknown" })] }),
      JSON.stringify({ candidates: [candidate({ category: "unknown" })] }),
      JSON.stringify({ candidates: [candidate({ name: "x".repeat(121) })] }),
      JSON.stringify({ candidates: [candidate({ description: "x".repeat(201) })] }),
      JSON.stringify({ candidates: [candidate({ content: "x".repeat(4001) })] }),
      JSON.stringify({ candidates: [candidate({ content: "" })] }),
    ]) {
      const result = validateModelCurationOutput(raw, context);
      expect(result.ok).toBe(false);
    }
  });
});
