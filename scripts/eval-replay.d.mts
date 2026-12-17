/** Types for `eval-replay.mjs`, which Node runs untyped and the unit test imports. */

export interface ReplayTaskSeed {
  location: string;
  name: string;
  description?: string;
  type: string;
  body: string;
}

export interface ReplayChecks {
  containsAll: string[];
  containsAny: string[];
  notContains: string[];
}

export interface ReplayTask {
  id: string;
  category?: string;
  prompt: string;
  expectedEntries: string[];
  expect: ReplayChecks;
  seed: ReplayTaskSeed[];
}

export interface ReplayUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  totalTokens: number | null;
}

export interface ParsedPiOutput {
  text: string;
  usage: ReplayUsage | null;
  stopReason: string | null;
  errorMessage: string | null;
}

export interface ScannedInjection {
  text: string;
  chars: number;
  sessionFiles: number;
}

export function validateTasksDocument(document: unknown, sourcePath: string): ReplayTask[];
export function normalizeRemoteUrl(raw: string): string | undefined;
export function encodeProjectKey(key: string, platform?: string): string;
export function normalizeUsage(usage: unknown): ReplayUsage | null;
export function parsePiOutput(stdout: string): ParsedPiOutput;
export function scanInjectedMemory(sessionDir: string): Promise<ScannedInjection>;
export function evaluateChecks(
  task: ReplayTask,
  text: string,
): { pass: boolean; missingAll: string[]; anyHit: boolean; forbidden: string[] };
export function buildPiArgs(options: {
  mode: "on" | "off";
  task: ReplayTask;
  model?: string;
  thinking?: string;
  agentDir: string;
  sessionDir: string;
  repoRoot: string;
}): string[];
