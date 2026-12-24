/**
 * Shared lexical duplicate detection for dream deterministic findings and the
 * dream_find_duplicates tool: CJK-bigram tokens, normalized-name equality and
 * an overlap-aware similarity score. Read-only and model-free.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { normalizeEntryNameKey } from "./entry-name.js";
import { searchTerms } from "./search.js";

/** Default similarity needed to group two entries as possible duplicates. */
export const DREAM_DUPLICATE_THRESHOLD = 0.5;
export const DREAM_DUPLICATE_MAX_CLUSTERS = 20;

/** The entry fields compared for duplicate detection. */
export interface DuplicateComparable {
  readonly name: string;
  readonly description: string;
  readonly body: string;
}

export interface PreparedDuplicate {
  readonly tokens: ReadonlySet<string>;
  readonly nameKey: string;
}

export type DuplicateEdgeReason = "same normalized name" | "token overlap";

export interface DuplicateEdge {
  readonly a: number;
  readonly b: number;
  readonly similarity: number;
  readonly reason: DuplicateEdgeReason;
}

export interface DuplicateCluster {
  readonly members: readonly number[];
  readonly edges: readonly DuplicateEdge[];
  readonly maxSimilarity: number;
}

/** Compatibility alias for the canonical name key (ADR-0095). */
export { normalizeEntryNameKey as normalizeDuplicateName } from "./entry-name.js";

/** CJK-bigram and ASCII tokens of one entry, common function bigrams dropped. */
export function duplicateTokens(entry: DuplicateComparable): Set<string> {
  return new Set(searchTerms(`${entry.name} ${entry.description} ${entry.body}`));
}

export function prepareDuplicateEntry(entry: DuplicateComparable): PreparedDuplicate {
  return {
    tokens: duplicateTokens(entry),
    nameKey: normalizeEntryNameKey(entry.name),
  };
}

/**
 * Compare two prepared entries: equal normalized names score 1; otherwise the
 * higher of Jaccard and containment, so a reworded or shorter duplicate is not
 * hidden by extra text. A single shared token never counts.
 */
export function duplicateSimilarity(
  left: PreparedDuplicate,
  right: PreparedDuplicate,
): { readonly similarity: number; readonly reason: DuplicateEdgeReason } {
  if (left.nameKey === right.nameKey) return { similarity: 1, reason: "same normalized name" };
  let intersection = 0;
  for (const token of left.tokens) if (right.tokens.has(token)) intersection += 1;
  if (intersection < 2) return { similarity: 0, reason: "token overlap" };
  const union = left.tokens.size + right.tokens.size - intersection;
  const jaccard = union === 0 ? 0 : intersection / union;
  const smaller = Math.min(left.tokens.size, right.tokens.size);
  const containment = smaller === 0 ? 0 : intersection / smaller;
  return { similarity: Math.max(jaccard, containment), reason: "token overlap" };
}

/**
 * Group entries whose normalized names match or whose token similarity reaches
 * the threshold. Each cluster lists its members and every qualifying edge.
 */
export function clusterDuplicates(
  entries: readonly DuplicateComparable[],
  threshold: number = DREAM_DUPLICATE_THRESHOLD,
): DuplicateCluster[] {
  const prepared = entries.map(prepareDuplicateEntry);
  const parent = entries.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root] as number;
    let cursor = index;
    while (parent[cursor] !== cursor) {
      const next = parent[cursor] as number;
      parent[cursor] = root;
      cursor = next;
    }
    return root;
  };
  const union = (left: number, right: number): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot;
  };
  const edges: DuplicateEdge[] = [];
  for (let a = 0; a < entries.length; a += 1) {
    const left = prepared[a];
    if (left === undefined) continue;
    for (let b = a + 1; b < entries.length; b += 1) {
      const right = prepared[b];
      if (right === undefined) continue;
      const result = duplicateSimilarity(left, right);
      if (result.similarity < threshold) continue;
      union(a, b);
      edges.push({ a, b, similarity: result.similarity, reason: result.reason });
    }
  }
  const groups = new Map<number, number[]>();
  for (let index = 0; index < entries.length; index += 1) {
    const root = find(index);
    const group = groups.get(root);
    if (group === undefined) groups.set(root, [index]);
    else group.push(index);
  }
  const clusters: DuplicateCluster[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const memberSet = new Set(members);
    const clusterEdges = edges.filter((edge) => memberSet.has(edge.a) && memberSet.has(edge.b));
    const maxSimilarity = clusterEdges.reduce((max, edge) => Math.max(max, edge.similarity), 0);
    clusters.push({ members, edges: clusterEdges, maxSimilarity });
  }
  return clusters;
}
