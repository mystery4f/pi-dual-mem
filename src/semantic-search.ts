/**
 * Optional semantic retrieval support for `dual_mem_list_memories`. The
 * provider is configured explicitly by the user as an external command; this
 * module never performs network calls or downloads models itself. The lexical
 * search path remains the default and the fallback.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import type { SemanticProviderConfig } from "./config.js";

export const SEMANTIC_TIMEOUT_MS = 30_000;
export const SEMANTIC_MAX_BUFFER = 8 * 1024 * 1024;
export const SEMANTIC_MIN_SIMILARITY = 0.35;

export interface SemanticSearchProvider {
  embed(texts: readonly string[]): Promise<readonly (readonly number[])[]>;
}

export class SemanticProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SemanticProviderError";
  }
}

/**
 * Build the default command-backed provider. The command receives
 * `{"texts":[...]}` on stdin and must print a JSON array of equal-length
 * numeric vectors on stdout; no shell is involved.
 */
export function createCommandSemanticProvider(
  config: SemanticProviderConfig,
): SemanticSearchProvider {
  return {
    async embed(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
      if (texts.length === 0) return [];
      const stdout = await runCommand(config, JSON.stringify({ texts }));
      let parsed: unknown;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        throw new SemanticProviderError("semantic provider returned invalid JSON");
      }
      return validateSemanticVectors(parsed, texts.length);
    },
  };
}

function runCommand(config: SemanticProviderConfig, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      config.command,
      [...(config.args ?? [])],
      {
        encoding: "utf8",
        timeout: SEMANTIC_TIMEOUT_MS,
        maxBuffer: SEMANTIC_MAX_BUFFER,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          const detail =
            stderr.trim() === "" ? error.message : `${error.message}: ${stderr.trim()}`;
          reject(new SemanticProviderError(`semantic provider failed: ${detail}`));
          return;
        }
        resolve(stdout);
      },
    );
    if (child.stdin === null) {
      reject(new SemanticProviderError("semantic provider stdin is unavailable"));
      return;
    }
    child.stdin.end(input);
  });
}

export function validateSemanticVectors(
  value: unknown,
  expectedCount: number,
): readonly (readonly number[])[] {
  if (!Array.isArray(value)) {
    throw new SemanticProviderError("semantic provider must return an array of vectors");
  }
  if (value.length !== expectedCount) {
    throw new SemanticProviderError(
      `semantic provider returned ${value.length} vectors for ${expectedCount} texts`,
    );
  }
  let dimension: number | undefined;
  const vectors: number[][] = [];
  for (let index = 0; index < value.length; index += 1) {
    const raw = value[index];
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new SemanticProviderError(
        `semantic provider vector ${index} must be a non-empty numeric array`,
      );
    }
    const vector: number[] = [];
    for (const component of raw) {
      if (typeof component !== "number" || !Number.isFinite(component)) {
        throw new SemanticProviderError(
          `semantic provider vector ${index} contains a non-finite number`,
        );
      }
      vector.push(component);
    }
    if (dimension === undefined) dimension = vector.length;
    else if (vector.length !== dimension) {
      throw new SemanticProviderError(
        `semantic provider vector ${index} has dimension ${vector.length}, expected ${dimension}`,
      );
    }
    vectors.push(vector);
  }
  return vectors;
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length !== right.length) {
    throw new SemanticProviderError(
      `cannot compare vectors of dimensions ${left.length} and ${right.length}`,
    );
  }
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

export function entrySemanticText(entry: {
  readonly name: string;
  readonly description?: string;
  readonly body: string;
}): string {
  return [entry.name, entry.description ?? "", entry.body].join("\n");
}

export function semanticProviderSignature(config: SemanticProviderConfig): string {
  return createHash("sha256")
    .update(JSON.stringify([config.command, config.args ?? []]))
    .digest("hex");
}

export function semanticTextHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
