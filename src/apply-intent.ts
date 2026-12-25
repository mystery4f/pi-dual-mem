/**
 * Durable apply intent for pending dream candidates. The intent is written
 * before the memory change so a retry after a failed review-decision write
 * verifies the change instead of applying it again.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { atomicWrite } from "./file-lock.js";
import { encodeProjectKey } from "./project-key.js";

export type ApplyIntentState = "applying" | "applied" | "failed";

export interface ApplyIntent {
  readonly schema: 1;
  readonly id: string;
  readonly projectKey: string;
  readonly state: ApplyIntentState;
  readonly at: string;
}

export function applyIntentDir(dataDir: string, projectKey: string): string {
  return join(dataDir, "reviews", encodeProjectKey(projectKey), "intents");
}

export function applyIntentPath(dataDir: string, projectKey: string, id: string): string {
  return join(applyIntentDir(dataDir, projectKey), `${id}.json`);
}

function isApplyIntent(value: unknown): value is ApplyIntent {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    record.schema === 1 &&
    typeof record.id === "string" &&
    typeof record.projectKey === "string" &&
    (record.state === "applying" || record.state === "applied" || record.state === "failed") &&
    typeof record.at === "string"
  );
}

export async function readApplyIntent(
  dataDir: string,
  projectKey: string,
  id: string,
): Promise<ApplyIntent | undefined> {
  let text: string;
  try {
    text = await readFile(applyIntentPath(dataDir, projectKey, id), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid apply intent for ${id}: ${String(error)}`);
  }
  if (!isApplyIntent(parsed) || parsed.id !== id || parsed.projectKey !== projectKey) {
    throw new Error(`Invalid apply intent for ${id}: unexpected record shape.`);
  }
  return parsed;
}

export async function writeApplyIntent(
  dataDir: string,
  projectKey: string,
  intent: ApplyIntent,
): Promise<void> {
  await atomicWrite(
    applyIntentPath(dataDir, projectKey, intent.id),
    `${JSON.stringify(intent, null, 2)}\n`,
  );
}

export async function clearApplyIntent(
  dataDir: string,
  projectKey: string,
  id: string,
): Promise<void> {
  await rm(applyIntentPath(dataDir, projectKey, id), { force: true });
}
