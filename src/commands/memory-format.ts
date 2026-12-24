/**
 * Pure formatting helpers shared by `/dual-mem` status, show, audit and log output.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ChangeRecord } from "../changes.js";
import { SELF_DOMAIN_HEADING } from "../domain-heading.js";
import { formatDate } from "../format-date.js";

/** Slice the injected domains section down to one shared domain or the self block. */
export function pickDomainsSection(text: string, target: string): string {
  if (text.trim() === "") return "";
  if (target === "all") return text;
  if (target === "profile" || target === "global") return "";
  const lines = text.split("\n");
  if (target === "self") {
    const start = lines.findIndex((line) => line.startsWith(SELF_DOMAIN_HEADING));
    return start === -1 ? "" : lines.slice(start).join("\n");
  }
  const start = lines.indexOf(`### ${target}`);
  if (start === -1) return "";
  let end = lines.findIndex(
    (line, index) => index > start && (line.startsWith("### ") || line.startsWith("## ")),
  );
  if (end === -1) end = lines.length;
  return lines.slice(start, end).join("\n");
}

export function formatChange(record: ChangeRecord): string {
  const from =
    record.scope === "global"
      ? "global"
      : record.scope === "profile"
        ? "profile"
        : (record.domain ?? "self");
  const to =
    record.targetScope === undefined
      ? undefined
      : record.targetScope === "profile"
        ? "profile"
        : record.targetScope === "global"
          ? "global"
          : (record.targetDomain ?? "self");
  const scope = to === undefined ? from : `${from}→${to}`;
  const name = record.name === undefined ? "" : ` ${record.name}`;
  const undo = record.undoneId === undefined ? "" : ` (undo of ${record.undoneId})`;
  return `${formatDate(record.timestamp) ?? record.timestamp} ${scope} ${record.operation}${name}${undo}`;
}

export function percentOf(usage: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.min(100, Math.round((usage / limit) * 100));
}

export function estimateTokens(text: string): number {
  let cjk = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    )
      cjk += 1;
  }
  return Math.round(cjk + (text.length - cjk) / 4);
}

export function countSnapshotEntries(section: string): number {
  return section
    .split("\n")
    .filter((line) => line.startsWith("- ") && !/^-\s+\(\d+ older entries hidden/.test(line))
    .length;
}
