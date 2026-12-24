/**
 * Documentation discovery and documented-fact duplicate checks. Project docs
 * cover README*.md, AGENTS.md and docs/**\/*.md; when given a pi agent
 * directory, user instruction files are also scanned: the agent AGENTS.md, the
 * parent AGENTS.md and the extra context directory configured by
 * `extraContext.dir` (default `context`). The LLM wiki vault is not read here.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { normalizeEntryNameKey } from "./entry-name.js";
import { searchTerms } from "./search.js";

export const DOC_MAX_FILE_BYTES = 512 * 1024;
export const DOCUMENTED_DUPLICATE_THRESHOLD = 0.7;
export const DOCUMENTED_DUPLICATE_MIN_SHARED_TOKENS = 4;
export const DEFAULT_EXTRA_CONTEXT_DIR = "context";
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

export interface DocumentedDuplicateOptions {
  /** Pi agent directory whose instruction files are part of the docs scope. */
  readonly agentDir?: string;
}

export interface DocumentationSource {
  /** Real absolute file path. */
  readonly file: string;
  /** Display path: project-relative for project docs, absolute for instruction files. */
  readonly path: string;
  readonly kind: "project" | "instruction";
}

interface DocumentationChunk {
  readonly path: string;
  readonly line: number;
  readonly tokens: ReadonlySet<string>;
}

function normalizeDocWithLineMap(docText: string): { text: string; lines: number[] } {
  let text = "";
  const lines: number[] = [];
  let line = 1;
  let pendingSpace = false;
  for (const sourceChar of docText) {
    if (sourceChar === "\n") line += 1;
    for (const rawChar of sourceChar.normalize("NFKC").toLowerCase()) {
      if (/\s/.test(rawChar)) {
        pendingSpace = text.length > 0;
        continue;
      }
      if (pendingSpace) {
        text += " ";
        lines.push(line);
        pendingSpace = false;
      }
      text += rawChar;
      for (let unit = 0; unit < rawChar.length; unit += 1) lines.push(line);
    }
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

function normalizeExtraContextDir(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalized === "" || normalized === "." || normalized === "..") return undefined;
  if (isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized)) return undefined;
  const parts = normalized.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return undefined;
  return normalized;
}

async function readExtraContextDir(realAgentDir: string): Promise<string> {
  try {
    const raw = await readFile(join(realAgentDir, "settings.json"), "utf8");
    const parsed = JSON.parse(raw) as { extraContext?: { dir?: unknown } };
    const configured = normalizeExtraContextDir(parsed?.extraContext?.dir);
    if (configured !== undefined) return configured;
  } catch {
    // Missing or invalid settings falls back to the default context directory.
  }
  return DEFAULT_EXTRA_CONTEXT_DIR;
}

async function collectInstructionSources(agentDir: string): Promise<DocumentationSource[]> {
  const sources: DocumentationSource[] = [];
  const realAgentDir = await realpath(resolve(agentDir)).catch(() => undefined);
  if (realAgentDir === undefined) return sources;
  const agentInfo = await lstat(realAgentDir).catch(() => undefined);
  if (agentInfo === undefined || !agentInfo.isDirectory()) return sources;

  const addFile = async (file: string, root: string): Promise<void> => {
    const info = await lstat(file).catch(() => undefined);
    if (info === undefined || info.isSymbolicLink() || !info.isFile()) return;
    if (info.size > DOC_MAX_FILE_BYTES) return;
    const real = await insideRoot(root, file);
    if (real === undefined) return;
    sources.push({ file: real, path: real, kind: "instruction" });
  };

  await addFile(join(realAgentDir, "AGENTS.md"), realAgentDir);
  const parentDir = dirname(realAgentDir);
  if (parentDir !== realAgentDir) {
    const parentReal = await realpath(parentDir).catch(() => undefined);
    if (parentReal !== undefined) {
      await addFile(join(parentReal, "AGENTS.md"), parentReal);
    }
  }

  const extraContextDir = await readExtraContextDir(realAgentDir);
  const contextDir = join(realAgentDir, extraContextDir);
  const contextInfo = await lstat(contextDir).catch(() => undefined);
  if (contextInfo === undefined || contextInfo.isSymbolicLink() || !contextInfo.isDirectory()) {
    return sources;
  }
  const realContextDir = await insideRoot(realAgentDir, contextDir);
  if (realContextDir === undefined) return sources;
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        const realDir = await insideRoot(realContextDir, full);
        if (realDir !== undefined) await walk(realDir);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        const info = await lstat(full).catch(() => undefined);
        if (info === undefined || info.isSymbolicLink() || info.size > DOC_MAX_FILE_BYTES) continue;
        const real = await insideRoot(realContextDir, full);
        if (real === undefined) continue;
        sources.push({ file: real, path: real, kind: "instruction" });
      }
    }
  };
  await walk(realContextDir);
  return sources;
}

/**
 * Collect every documentation source in scope: project docs first, then user
 * instruction files when `agentDir` is provided. Paths are real and deduped.
 */
export async function collectDocumentationSources(
  projectRoot: string,
  agentDir?: string,
): Promise<DocumentationSource[]> {
  const sources: DocumentationSource[] = [];
  const seen = new Set<string>();
  const add = (source: DocumentationSource): void => {
    if (seen.has(source.file)) return;
    seen.add(source.file);
    sources.push(source);
  };
  const realRoot = await realpath(resolve(projectRoot)).catch(() => undefined);
  if (realRoot !== undefined) {
    for (const file of await collectDocFiles(realRoot)) {
      const real = await insideRoot(realRoot, file);
      if (real === undefined) continue;
      const rel = relative(realRoot, real).split("\\").join("/");
      if (!allowedDocRelative(rel)) continue;
      add({ file: real, path: rel, kind: "project" });
    }
  }
  if (agentDir !== undefined && agentDir.trim() !== "") {
    for (const source of await collectInstructionSources(agentDir)) add(source);
  }
  return sources.sort((left, right) => left.path.localeCompare(right.path));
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
 * Find the strongest project-doc or user-instruction chunk that already
 * documents a proposed entry. Returns undefined when no allowed doc matches.
 */
export async function findDocumentedDuplicate(
  projectRoot: string,
  entry: DocumentationEntryInput,
  options: DocumentedDuplicateOptions = {},
): Promise<DocumentedDuplicateMatch | undefined> {
  const entryText = `${entry.name} ${entry.description ?? ""} ${entry.content}`;
  const entryTokens = new Set(searchTerms(entryText));
  if (entryTokens.size < DOCUMENTED_DUPLICATE_MIN_SHARED_TOKENS) return undefined;
  const normalizedContent = normalizeEntryNameKey(entry.content);
  let best: DocumentedDuplicateMatch | undefined;
  for (const source of await collectDocumentationSources(projectRoot, options.agentDir)) {
    const info = await stat(source.file).catch(() => undefined);
    if (info === undefined || info.size > DOC_MAX_FILE_BYTES) continue;
    const content = await readFile(source.file, "utf8").catch(() => undefined);
    if (content === undefined) continue;
    if (normalizedContent.length >= MIN_EXACT_PHRASE_CHARS) {
      const exactLine = locateNormalizedPhrase(content, normalizedContent);
      if (exactLine !== undefined) return { path: source.path, line: exactLine, similarity: 1 };
    }
    for (const chunk of documentationChunks(source.path, content)) {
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
