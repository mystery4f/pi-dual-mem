/**
 * Optional semantic search provider contract: explicit command execution,
 * vector validation, and cosine similarity used by `dual_mem_list_memories`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import {
  cosineSimilarity,
  createCommandSemanticProvider,
  validateSemanticVectors,
} from "../../src/semantic-search.js";

function commandWith(script: string) {
  return { command: process.execPath, args: ["-e", script] };
}

const EMBED_SCRIPT = [
  "let input='';",
  "process.stdin.on('data', d => input += d).on('end', () => {",
  "  const { texts } = JSON.parse(input);",
  "  const vectors = texts.map((text) => [text.includes('cat') ? 1 : 0, text.includes('dog') ? 1 : 0]);",
  "  process.stdout.write(JSON.stringify(vectors));",
  "});",
].join("");

describe("semantic search provider", () => {
  it("runs the configured command with JSON stdin and parses vectors", async () => {
    const provider = createCommandSemanticProvider(commandWith(EMBED_SCRIPT));
    const vectors = await provider.embed(["a cat", "a dog"]);
    expect(vectors).toEqual([
      [1, 0],
      [0, 1],
    ]);
  });

  it("returns no vectors without spawning for an empty input", async () => {
    const provider = createCommandSemanticProvider({
      command: "/definitely/not/a/real/command",
    });
    await expect(provider.embed([])).resolves.toEqual([]);
  });

  it("rejects invalid JSON output", async () => {
    const provider = createCommandSemanticProvider(commandWith("process.stdout.write('not json')"));
    await expect(provider.embed(["text"])).rejects.toThrow(
      "semantic provider returned invalid JSON",
    );
  });

  it("rejects a vector count mismatch", async () => {
    const provider = createCommandSemanticProvider(
      commandWith("process.stdout.write(JSON.stringify([[1, 0]]))"),
    );
    await expect(provider.embed(["one", "two"])).rejects.toThrow(
      "semantic provider returned 1 vectors for 2 texts",
    );
  });

  it("rejects non-numeric, empty and mismatched vectors", () => {
    expect(() => validateSemanticVectors("nope", 0)).toThrow("must return an array of vectors");
    expect(() => validateSemanticVectors([[]], 1)).toThrow("must be a non-empty numeric array");
    expect(() => validateSemanticVectors([["1"]], 1)).toThrow("contains a non-finite number");
    expect(() => validateSemanticVectors([[1, 0], [1]], 2)).toThrow(
      "vector 1 has dimension 1, expected 2",
    );
  });

  it("computes cosine similarity with a zero-vector guard", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
    expect(() => cosineSimilarity([1], [1, 0])).toThrow("cannot compare vectors");
  });
});
