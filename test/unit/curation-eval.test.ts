import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { analyzeUserPrompt } from "../../src/curate.js";

interface ExpectedCandidate {
  scope: "global" | "domain";
  domain?: string;
  category: string;
  content: string;
}

interface FixtureLine {
  id: string;
  prompt: string;
  expected: ExpectedCandidate | null;
}

const MIN_PRECISION = 0.95;
const MIN_RECALL = 0.8;
const ACTIVE_DOMAINS = ["frontend"];
const DEFINED_DOMAINS = ["frontend", "backend"];

function readJsonl(filePath: string): FixtureLine[] {
  return readFileSync(filePath, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as FixtureLine);
}

function matches(
  actual: ReturnType<typeof analyzeUserPrompt>,
  expected: ExpectedCandidate,
): boolean {
  if (actual === undefined) return false;
  if (actual.scope !== expected.scope) return false;
  if (actual.category !== expected.category) return false;
  if (actual.content !== expected.content) return false;
  if (expected.domain !== undefined && actual.domain !== expected.domain) return false;
  if (expected.domain === undefined && actual.domain !== undefined) return false;
  return true;
}

describe("curation precision evaluation", () => {
  it("meets the documented precision and recall thresholds on the holdout set", () => {
    const fixturePath =
      process.env.PI_DUAL_MEM_EVAL_FIXTURE === undefined
        ? resolve(process.cwd(), "eval/curation/holdout.jsonl")
        : resolve(process.cwd(), process.env.PI_DUAL_MEM_EVAL_FIXTURE);
    const samples = readJsonl(fixturePath);
    expect(samples.length).toBeGreaterThan(0);

    if (process.env.PI_DUAL_MEM_EVAL_FIXTURE === undefined) {
      const tuning = readJsonl(resolve(process.cwd(), "eval/curation/tuning.jsonl"));
      const tuningPrompts = new Set(tuning.map((sample) => sample.prompt));
      for (const sample of samples) {
        expect(tuningPrompts.has(sample.prompt), sample.id).toBe(false);
      }
      expect(samples.length).toBeGreaterThanOrEqual(20);
    }

    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let trueNegatives = 0;
    for (const sample of samples) {
      const actual = analyzeUserPrompt({
        prompt: sample.prompt,
        activeDomains: ACTIVE_DOMAINS,
        definedDomains: DEFINED_DOMAINS,
      });
      if (sample.expected === null) {
        if (actual === undefined) trueNegatives += 1;
        else {
          falsePositives += 1;
          console.log(`[curation-eval] ${sample.id} false positive: ${JSON.stringify(actual)}`);
        }
      } else if (matches(actual, sample.expected)) {
        truePositives += 1;
      } else {
        if (actual === undefined) falseNegatives += 1;
        else {
          falsePositives += 1;
          falseNegatives += 1;
          console.log(
            `[curation-eval] ${sample.id} mismatch: expected ${JSON.stringify(sample.expected)}, got ${JSON.stringify(actual)}`,
          );
        }
      }
    }
    const precision = truePositives / (truePositives + falsePositives);
    const recall = truePositives / (truePositives + falseNegatives);
    console.log(
      `[curation-eval] samples=${samples.length} TP=${truePositives} FP=${falsePositives} FN=${falseNegatives} TN=${trueNegatives} precision=${precision.toFixed(3)} recall=${recall.toFixed(3)} minPrecision=${MIN_PRECISION} minRecall=${MIN_RECALL}`,
    );
    expect(precision).toBeGreaterThanOrEqual(MIN_PRECISION);
    expect(recall).toBeGreaterThanOrEqual(MIN_RECALL);
  });
});
