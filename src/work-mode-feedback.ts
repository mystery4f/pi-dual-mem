/**
 * Cross-project work-mode feedback ledger. Dream runs report workflow friction
 * in `workModeComplaints`; this append-only JSONL file keeps those complaints
 * for plugin maintenance. It is not a memory library and never enters prompts.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withFileLock } from "./file-lock.js";

export const WORK_MODE_FEEDBACK_VERSION = 1;
/** Same limits as the dream tool accepts for `workModeComplaints`. */
export const WORK_MODE_FEEDBACK_MAX_COMPLAINTS = 5;
export const WORK_MODE_FEEDBACK_MAX_COMPLAINT_CHARS = 300;

export interface WorkModeFeedbackRecord {
  readonly version: 1;
  readonly at: string;
  readonly projectKey: string;
  readonly model: string;
  readonly reportPath?: string;
  readonly complaints: readonly string[];
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function validateComplaints(value: unknown): readonly string[] {
  if (!Array.isArray(value)) throw new Error("complaints must be an array.");
  if (value.length === 0) throw new Error("complaints must not be empty.");
  if (value.length > WORK_MODE_FEEDBACK_MAX_COMPLAINTS) {
    throw new Error(`complaints must contain at most ${WORK_MODE_FEEDBACK_MAX_COMPLAINTS} items.`);
  }
  const complaints: string[] = [];
  for (const item of value) {
    if (!nonEmptyString(item)) throw new Error("complaints items must be non-empty strings.");
    if (item.length > WORK_MODE_FEEDBACK_MAX_COMPLAINT_CHARS) {
      throw new Error(
        `complaints items must be <=${WORK_MODE_FEEDBACK_MAX_COMPLAINT_CHARS} characters.`,
      );
    }
    complaints.push(item);
  }
  return complaints;
}

function validateRecord(raw: unknown): WorkModeFeedbackRecord {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Work-mode feedback record must be an object.");
  }
  const record = raw as Record<string, unknown>;
  if (record.version !== WORK_MODE_FEEDBACK_VERSION) {
    throw new Error(`version must be ${WORK_MODE_FEEDBACK_VERSION}.`);
  }
  if (!nonEmptyString(record.at) || Number.isNaN(Date.parse(record.at))) {
    throw new Error("at must be a valid ISO timestamp string.");
  }
  if (!nonEmptyString(record.projectKey)) throw new Error("projectKey must be a non-empty string.");
  if (!nonEmptyString(record.model)) throw new Error("model must be a non-empty string.");
  if (record.reportPath !== undefined && !nonEmptyString(record.reportPath)) {
    throw new Error("reportPath must be a non-empty string.");
  }
  const complaints = validateComplaints(record.complaints);
  return {
    version: WORK_MODE_FEEDBACK_VERSION,
    at: record.at,
    projectKey: record.projectKey,
    model: record.model,
    ...(record.reportPath === undefined ? {} : { reportPath: record.reportPath }),
    complaints,
  };
}

export class WorkModeFeedbackStore {
  private filePath: string;

  constructor(dataDir: string) {
    this.filePath = join(dataDir, "feedback", "work-mode.jsonl");
  }

  get path(): string {
    return this.filePath;
  }

  /** Re-point the ledger after settings are resolved or refreshed. */
  configure(dataDir: string): void {
    this.filePath = join(dataDir, "feedback", "work-mode.jsonl");
  }

  async append(record: WorkModeFeedbackRecord): Promise<void> {
    const valid = validateRecord(record);
    await mkdir(dirname(this.filePath), { recursive: true });
    await withFileLock(`${this.filePath}.lock`, async () => {
      await appendFile(this.filePath, `${JSON.stringify(valid)}\n`, "utf8");
    });
  }

  /** Newest first; malformed lines are skipped and a missing file reads as empty. */
  async recent(limit = 10): Promise<readonly WorkModeFeedbackRecord[]> {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const records: WorkModeFeedbackRecord[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() === "") continue;
      try {
        records.push(validateRecord(JSON.parse(line)));
      } catch {
        // One bad line never hides the rest of the ledger.
      }
    }
    const cap = Number.isInteger(limit) && limit > 0 ? limit : 0;
    return records.reverse().slice(0, cap);
  }
}
