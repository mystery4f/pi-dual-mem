/**
 * Project documentation discovery and documented-fact duplicate checks. Scans
 * only project-root README*.md, AGENTS.md and docs/**\/*.md with the same
 * symlink and root-escape rules as the dream docs tools; the LLM wiki vault is
 * not read here (see ADR-0062 known limits).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { searchTerms } from "./search.js";

export const DOC_MAX_FILE_BYTES = 512 * 1024;
export const DOCUMENTED_DUPLICATE_THRESHOLD = 0.7;
export const DOCUMENTED_DUPLICATE_MIN_SHARED_TOKENS = 4;
const MAX_DOCUMENT_CHUNK_CHARS = 1_000;
const MIN_EXACT_PHRASE_CHARS = 12;

export interface DocumentedDuplicateMatch {
  readonly path: string;
  readonly line: number;
  readonly similarity: number;
}

export interface DocumentationEntryInput {
  readonly name: string;
  readonly description?: string;
  readonly content: string;
}

interface DocumentationChunk {
  readonly path: string;
  readonly line: number;
  readonly tokens: ReadonlySet<string>;
}

function normalizeForMatch(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function normalizeDocWithLineMap(docText: string): { text: string; lines: number[] } {
  let text = "";
  const lines: number[] = [];
  let line = 1;
  let pendingSpace = false;
  for (const ch of docText.toLowerCase()) {
    if (ch === "\n") line += 1;
    if (/\s/.test(ch)) {
      pendingSpace = text.length > 0;
      continue;
    }
    if (pendingSpace) {
      text += " ";
      lines.push(line);
      pendingSpace = false;
    }
    text += ch;
    for (let unit = 0; unit < ch.length; unit += 1) lines.push(line);
  }
  return { text, lines };
}

function locateNormalizedPhrase(docText: string, phrase: string): number | undefined {
  const normalized = normalizeDocWithLineMap(docText);
  const index = normalized.text.indexOf(phrase);
  return index < 0 ? undefined : normalized.lines[index];
}

/** Whether a project-relative path is a documentation file in the allowed scope. */
export function allowedDocRelative(rel: string): boolean {
  const normalized = rel.split("\\").join("/");
  if (
    normalized === "" ||
    normalized.startsWith("../") ||
    normalized === ".." ||
    isAbsolute(normalized)
  ) {
    return false;
  }
  if (normalized === "AGENTS.md" || /^README[^/]*\.md$/i.test(normalized)) return true;
  return normalized.startsWith("docs/") && normalized.toLowerCase().endsWith(".md");
}

/** Resolve a path inside the real project root; undefined when it escapes. */
export async function insideRoot(root: string, filePath: string): Promise<string | undefined> {
  try {
    const realRoot = await realpath(root);
    const realFile = await realpath(filePath);
    if (realFile === realRoot) return undefined;
    if (!realFile.startsWith(`${realRoot}${sep}`)) return undefined;
    return realFile;
  } catch {
    return undefined;
  }
}

/** Collect readable Markdown files inside the project documentation scope. */
export async function collectDocFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  let rootNames: string[] = [];
  try {
    rootNames = await readdir(root);
  } catch {
    return files;
  }
  for (const name of rootNames) {
    if (name === "AGENTS.md" || /^README[^/]*\.md$/i.test(name)) {
      const full = join(root, name);
      const info = await stat(full).catch(() => undefined);
      if (info?.isFile() && (await insideRoot(root, full)) !== undefined) files.push(full);
    }
  }
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        const realDir = await insideRoot(root, full);
        if (realDir !== undefined) await walk(realDir);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        files.push(full);
      }
    }
  };
  const docsDir = join(root, "docs");
  const docsInfo = await lstat(docsDir).catch(() => undefined);
  if (docsInfo !== undefined && !docsInfo.isSymbolicLink() && docsInfo.isDirectory()) {
    const realDocs = await insideRoot(root, docsDir);
    if (realDocs !== undefined) await walk(realDocs);
  }
  return files.sort((left, right) => relative(root, left).localeCompare(relative(root, right)));
}

function blockChunks(
  rel: string,
  startLine: number,
  lines: readonly string[],
): DocumentationChunk[] {
  const chunks: DocumentationChunk[] = [];
  let current: string[] = [];
  let currentChars = 0;
  const flush = (): void => {
    const text = current.join("\n").trim();
    current = [];
    currentChars = 0;
    if (text === "") return;
    chunks.push({ path: rel, line: startLine, tokens: new Set(searchTerms(text)) });
  };
  for (const line of lines) {
    if (line.length > MAX_DOCUMENT_CHUNK_CHARS) {
      flush();
      for (let offset = 0; offset < line.length; offset += MAX_DOCUMENT_CHUNK_CHARS) {
        const text = line.slice(offset, offset + MAX_DOCUMENT_CHUNK_CHARS);
        chunks.push({ path: rel, line: startLine, tokens: new Set(searchTerms(text)) });
      }
      continue;
    }
    if (currentChars > 0 && currentChars + line.length + 1 > MAX_DOCUMENT_CHUNK_CHARS) flush();
    current.push(line);
    currentChars += line.length + 1;
  }
  flush();
  return chunks;
}

function documentationChunks(rel: string, content: string): DocumentationChunk[] {
  const lines = content.split(/\r?\n/);
  const chunks: DocumentationChunk[] = [];
  let block: string[] = [];
  let blockStart = 1;
  const flushBlock = (): void => {
    if (block.length === 0) return;
    chunks.push(...blockChunks(rel, blockStart, block));
    block = [];
  };
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "" || /^#{1,6}\s/.test(line)) flushBlock();
    if (line.trim() === "") continue;
    if (block.length === 0) blockStart = index + 1;
    block.push(line);
  }
  flushBlock();
  return chunks;
}

function similarityFor(entryTokens: ReadonlySet<string>, chunkTokens: ReadonlySet<string>): number {
  let shared = 0;
  for (const token of entryTokens) if (chunkTokens.has(token)) shared += 1;
  if (shared < DOCUMENTED_DUPLICATE_MIN_SHARED_TOKENS) return 0;
  const union = entryTokens.size + chunkTokens.size - shared;
  if (union <= 0) return 0;
  const containment = shared / Math.min(entryTokens.size, chunkTokens.size);
  const jaccard = shared / union;
  return Math.max(containment, jaccard);
}

/**
 * Find the strongest project-doc chunk that already documents a proposed entry.
 * Returns undefined when no doc file matches or the project root is unreadable.
 */
export async function findDocumentedDuplicate(
  projectRoot: string,
  entry: DocumentationEntryInput,
): Promise<DocumentedDuplicateMatch | undefined> {
  const realRoot = await realpath(resolve(projectRoot)).catch(() => undefined);
  if (realRoot === undefined) return undefined;
  const entryText = `${entry.name} ${entry.description ?? ""} ${entry.content}`;
  const entryTokens = new Set(searchTerms(entryText));
  if (entryTokens.size < DOCUMENTED_DUPLICATE_MIN_SHARED_TOKENS) return undefined;
  const normalizedContent = normalizeForMatch(entry.content);
  let best: DocumentedDuplicateMatch | undefined;
  for (const file of await collectDocFiles(realRoot)) {
    const real = await insideRoot(realRoot, file);
    if (real === undefined) continue;
    const info = await stat(real).catch(() => undefined);
    if (info === undefined || info.size > DOC_MAX_FILE_BYTES) continue;
    const rel = relative(realRoot, real).split("\\").join("/");
    if (!allowedDocRelative(rel)) continue;
    const content = await readFile(real, "utf8").catch(() => undefined);
    if (content === undefined) continue;
    const chunks = documentationChunks(rel, content);
    if (normalizedContent.length >= MIN_EXACT_PHRASE_CHARS) {
      const exactLine = locateNormalizedPhrase(content, normalizedContent);
      if (exactLine !== undefined) return { path: rel, line: exactLine, similarity: 1 };
    }
    for (const chunk of chunks) {
      const similarity = similarityFor(entryTokens, chunk.tokens);
      if (similarity < DOCUMENTED_DUPLICATE_THRESHOLD) continue;
      if (
        best === undefined ||
        similarity > best.similarity ||
        (similarity === best.similarity &&
          (chunk.path < best.path || (chunk.path === best.path && chunk.line < best.line)))
      ) {
        best = { path: chunk.path, line: chunk.line, similarity };
      }
    }
  }
  return best;
}
