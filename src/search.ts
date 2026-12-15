/**
 * Shared search helpers: substring matching for entry lookup tools and query
 * tokenization for `dual_mem_list_memories`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { EntryRecord } from "./entry-file.js";

/**
 * Common Chinese function-word bigrams ignored during query tokenization.
 * Written as escapes because `src` is gated to ASCII (check:english).
 */
const STOP_BIGRAMS = new Set([
  "\u8fd9\u4e2a",
  "\u90a3\u4e2a",
  "\u7136\u540e",
  "\u5c31\u662f",
  "\u6211\u4eec",
  "\u4f60\u4eec",
  "\u53ef\u4ee5",
  "\u4e0d\u662f",
  "\u6ca1\u6709",
  "\u4e00\u4e2a",
  "\u73b0\u5728",
  "\u5e94\u8be5",
  "\u5982\u679c",
  "\u56e0\u4e3a",
  "\u6240\u4ee5",
  "\u4f46\u662f",
  "\u8fd8\u662f",
  "\u6216\u8005",
  "\u9700\u8981",
  "\u7684\u8bdd",
  "\u4ec0\u4e48",
  "\u600e\u4e48",
  "\u8fd9\u6837",
  "\u8fd9\u4e9b",
  "\u90a3\u4e9b",
  "\u53e6\u5916",
  "\u6bd4\u5982",
  "\u5e0c\u671b",
  "\u770b\u770b",
  "\u53d1\u73b0",
  "\u95ee\u9898",
  "\u4e3b\u8981",
  "\u573a\u666f",
  "\u5c5e\u4e8e",
  "\u5176\u4e2d",
  "\u65f6\u5019",
  "\u65b9\u9762",
  "\u5176\u5b83",
  "\u4ee5\u53ca",
  "\u4e4b\u7c7b",
  "\u4e00\u4e0b",
  "\u91cc\u9762",
  "\u51fa\u6765",
  "\u8fd8\u6709",
  "\u5173\u4e8e",
  "\u5f53\u524d",
  "\u60c5\u51b5",
  "\u591a\u5c11",
  "\u662f\u5426",
  "\u8fdb\u884c",
  "\u4e4b\u524d",
  "\u4e4b\u540e",
  "\u8fd9\u5757",
  "\u53ef\u80fd",
  "\u5df2\u7ecf",
  "\u6b63\u5728",
  "\u81ea\u5df1",
  "\u4e00\u4e9b",
  "\u8fd9\u79cd",
  "\u90a3\u79cd",
  "\u4e00\u6837",
  "\u4e0d\u80fd",
  "\u4e0d\u8981",
  "\u4e0d\u7528",
  "\u4e0d\u4f1a",
]);

/** Latin/digit token, including path and identifier separators. */
const ASCII_TOKEN = /[a-z0-9][a-z0-9_./-]*/g;
const CJK_RUN = /[\u4e00-\u9fff]+/g;

/** True when the query substring appears in the name, description, or body. */
export function entryMatchesSubstring(
  entry: Pick<EntryRecord, "name" | "description" | "body">,
  needle: string,
): boolean {
  return (
    entry.name.includes(needle) ||
    entry.description?.includes(needle) ||
    entry.body.includes(needle)
  );
}

/**
 * Split a query into lowercase search terms: Latin tokens of at least two
 * characters (slash, dot, dash, underscore kept for paths and identifiers) plus
 * overlapping CJK bigrams. A single-character CJK run stays whole. If nothing
 * remains after filtering, the trimmed query itself is the term.
 */
export function searchTerms(query: string): string[] {
  const lower = query.toLowerCase();
  const terms: string[] = [];
  for (const match of lower.matchAll(ASCII_TOKEN)) {
    const token = match[0];
    if (token.length >= 2) terms.push(token);
  }
  for (const run of lower.match(CJK_RUN) ?? []) {
    if (run.length === 1) {
      terms.push(run);
      continue;
    }
    for (let index = 0; index + 1 < run.length; index += 1) {
      const bigram = run.slice(index, index + 2);
      if (!STOP_BIGRAMS.has(bigram)) terms.push(bigram);
    }
  }
  const unique = [...new Set(terms)];
  if (unique.length > 0) return unique;
  const fallback = lower.trim();
  return fallback === "" ? [] : [fallback];
}
