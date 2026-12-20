/**
 * Unified debug log for pi-dual-mem. Every record carries a module tag such as
 * `[pi-dual-mem:config]` and, on the key session and tool nodes, a structured
 * snapshot. Appends are best effort and serialized in-process, so a failed or
 * concurrent write can never break a hook, tool or command and never interleaves
 * two records. A defensive sanitizer keeps memory entry bodies, descriptions,
 * secrets, tokens and auth headers out of the file.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

/** Modules allowed as the `[pi-dual-mem:<tag>]` prefix. */
export type DebugModule =
  | "config"
  | "session"
  | "inject"
  | "capture"
  | "dream"
  | "tools"
  | "recall";

export interface DebugSettings {
  readonly enabled: boolean;
  readonly path: string;
}

export interface DebugLoggerOptions {
  /** Wall clock override for tests. */
  readonly now?: () => Date;
  /** Append override for tests; defaults to `node:fs/promises` appendFile. */
  readonly append?: (path: string, data: string) => Promise<void>;
  /** Directory creation override for tests; defaults to `node:fs/promises` mkdir. */
  readonly ensureDir?: (path: string) => Promise<void>;
}

const MODULE_PREFIX = "pi-dual-mem";
/**
 * A key is redacted when its trailing dotted/dashed segment is one of these
 * words, so `entryBody`/`description`/`token`/`authHeaders` never reach disk
 * while `descriptionCharLimit` and `projectKey` still pass through.
 */
const REDACT_KEY =
  /(secrets?|tokens?|passwords?|passwd|credentials?|authorization|apikey|api[_-]?keys?|access[_-]?keys?|private[_-]?keys?|bodies|body|descriptions?|contents?|content|prompts?|texts?|text|headers?)$/i;
const MAX_STRING = 2_000;
const MAX_ARRAY = 100;
const MAX_DEPTH = 6;

export class DebugLogger {
  #settings: DebugSettings = { enabled: false, path: "" };
  #queue: Promise<void> = Promise.resolve();
  readonly #now: () => Date;
  readonly #append: (path: string, data: string) => Promise<void>;
  readonly #ensureDir: (path: string) => Promise<void>;

  constructor(options: DebugLoggerOptions = {}) {
    this.#now = options.now ?? (() => new Date());
    this.#append = options.append ?? ((path, data) => appendFile(path, data, "utf8"));
    this.#ensureDir =
      options.ensureDir ?? ((path) => mkdir(path, { recursive: true }).then(() => undefined));
  }

  configure(settings: DebugSettings): void {
    this.#settings = settings;
  }

  isEnabled(): boolean {
    return this.#settings.enabled && this.#settings.path !== "";
  }

  /** Queue one complete record; returns at once and never throws into the caller. */
  log(module: DebugModule, event: string, snapshot?: Record<string, unknown>): void {
    if (!this.isEnabled()) return;
    const line = this.#format(module, event, snapshot);
    const path = this.#settings.path;
    this.#queue = this.#queue.then(() => this.#write(path, line)).catch(() => undefined);
  }

  /** Resolve once every queued record has been written (tests, shutdown). */
  async flush(): Promise<void> {
    await this.#queue;
  }

  #format(module: DebugModule, event: string, snapshot?: Record<string, unknown>): string {
    let payload = "";
    if (snapshot !== undefined) {
      try {
        payload = ` ${JSON.stringify(sanitize(snapshot))}`;
      } catch {
        payload = " [unserializable]";
      }
    }
    return `${this.#now().toISOString()} [${MODULE_PREFIX}:${module}] ${event}${payload}\n`;
  }

  async #write(path: string, line: string): Promise<void> {
    try {
      await this.#ensureDir(dirname(path));
      await this.#append(path, line);
    } catch {
      // Best effort: a failed debug write must never reach the caller.
    }
  }
}

function sanitize(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return "[depth]";
  if (typeof value === "string") {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}\u2026` : value;
  }
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value))
    return value.slice(0, MAX_ARRAY).map((item) => sanitize(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    out[key] = REDACT_KEY.test(key) ? "[redacted]" : sanitize(entry, depth + 1);
  }
  return out;
}

/** Shared logger the extension configures from the resolved debug config. */
export const debugLogger = new DebugLogger();
