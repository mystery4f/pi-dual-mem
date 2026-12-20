/**
 * Plain-text reports for `/dual-mem captures` and `/dual-mem captures clear`.
 * Output is bounded and redacted, never a raw JSON dump.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { CaptureClearResult, CaptureInspectResult, CaptureRecord } from "./capture-store.js";
import { redactSecrets } from "./quarantine.js";

const SKIPPED_VIEW_LIMIT = 20;

function cleanText(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const cleaned = [...value]
    .map((char) => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127 ? " " : char;
    })
    .join("");
  const redacted = redactSecrets(cleaned.replace(/\s+/g, " ").trim()).trim();
  return redacted.length > limit ? `${redacted.slice(0, Math.max(0, limit - 3))}...` : redacted;
}

function summarizeRecord(record: CaptureRecord): string {
  if (record.kind === "tool") {
    const tool: unknown = record.tool;
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) {
      return "tool (malformed)";
    }
    const shape = tool as Record<string, unknown>;
    const detail =
      shape.path !== undefined
        ? `path ${cleanText(shape.path, 110)}`
        : shape.error !== undefined
          ? `error ${cleanText(shape.error, 110)}`
          : shape.target !== undefined
            ? `target ${cleanText(shape.target, 110)}`
            : undefined;
    const prefix = `tool ${cleanText(shape.name, 60)} (${cleanText(shape.outcome, 20)})`;
    return detail === undefined ? prefix : `${prefix} - ${detail}`;
  }
  if (record.kind === "user") {
    const text = typeof record.text === "string" ? cleanText(record.text, 140) : "";
    return text === "" ? "user (no text)" : `user - "${text}"`;
  }
  if (record.kind === "assistant") {
    const parts: string[] = [];
    if (typeof record.text === "string" && record.text.trim() !== "") {
      parts.push(`text "${cleanText(record.text, 90)}"`);
    }
    if (typeof record.thinking === "string" && record.thinking.trim() !== "") {
      parts.push(`thinking "${cleanText(record.thinking, 90)}"`);
    }
    return parts.length === 0 ? "assistant" : `assistant - ${parts.join("; ")}`;
  }
  return cleanText(record.kind, 20);
}

/** Format the read-only capture view for one project. */
export function formatCaptureInspectReport(
  result: CaptureInspectResult,
  projectKey: string,
): string {
  const lines: string[] = ["pi-dual-mem captures (read-only; nothing was changed)"];
  lines.push(`Project: ${cleanText(projectKey, 120)}`);
  if (!result.ok) {
    lines.push(`Cannot view captures: ${cleanText(result.message, 400)} Nothing was changed.`);
    if (result.path !== undefined) lines.push(`Path: ${cleanText(result.path, 240)}`);
    return lines.join("\n");
  }
  lines.push(
    `Active records: ${result.active} (window: latest ${result.window}, outside window: ${result.outsideWindow})`,
  );
  lines.push(`Archive records: ${result.archive}`);
  if (result.records.length === 0) {
    lines.push("Recent active records: none.");
    return lines.join("\n");
  }
  const start = result.active - result.records.length;
  const backlogBefore = result.active - result.window;
  lines.push(
    `Recent active records (showing ${result.records.length} of ${result.active}, oldest to newest):`,
  );
  result.records.forEach((record, index) => {
    const position = start + index;
    const scope =
      position < backlogBefore ? `backlog outside ${result.window}-record window` : "within window";
    lines.push(
      `- [${scope}] ${cleanText(record.createdAt, 40)} ${cleanText(record.id, 80)} - ${summarizeRecord(record)}`,
    );
  });
  return lines.join("\n");
}

/** Format the outcome of clearing one project's capture records. */
export function formatCaptureClearReport(
  result: CaptureClearResult,
  projectKey: string,
  archiveRequested: boolean,
): string {
  const lines: string[] = [`pi-dual-mem captures clear (project: ${cleanText(projectKey, 120)})`];
  if (!result.ok) {
    lines.push(`Capture clear failed: ${cleanText(result.message, 400)}`);
    if (result.path !== undefined) lines.push(`Path: ${cleanText(result.path, 240)}`);
    lines.push(
      result.removed === undefined
        ? "Nothing was deleted."
        : `Removed before failure: ${result.removed.active} active, ${result.removed.archive} archived.`,
    );
    return lines.join("\n");
  }
  lines.push(`Removed active capture records: ${result.removed.length}`);
  lines.push(
    archiveRequested
      ? `Removed archived capture records: ${result.removedArchive.length}`
      : "Archive records: kept (not requested)",
  );
  if (result.skipped.length > 0) {
    lines.push(`Skipped files: ${result.skipped.length}`);
    for (const item of result.skipped.slice(0, SKIPPED_VIEW_LIMIT)) {
      lines.push(
        `- ${cleanText(item.directory, 20)}/${cleanText(item.name, 120)}: ${cleanText(item.reason, 40)}`,
      );
    }
    if (result.skipped.length > SKIPPED_VIEW_LIMIT) {
      lines.push(`- and ${result.skipped.length - SKIPPED_VIEW_LIMIT} more skipped files`);
    }
  } else {
    lines.push("Skipped files: none");
  }
  lines.push(
    "Only validated capture record files in the targeted directories were removed; other files and memory stores were not touched.",
  );
  return lines.join("\n");
}
