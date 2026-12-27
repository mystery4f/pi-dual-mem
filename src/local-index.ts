/**
 * Local SQLite FTS5 search index. It lives in the OS cache directory, never in
 * the synced data directory, and is treated as a disposable derived cache.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";

const SCHEMA_VERSION = "1";

export interface IndexedEntry {
  readonly id: string;
  readonly library: string;
  readonly domain: string;
  readonly scope: string;
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly path: string;
  readonly updatedAt: number;
}

export interface SearchHit {
  readonly id: string;
  readonly score: number;
}

export interface SyncReport {
  readonly added: number;
  readonly updated: number;
  readonly removed: number;
  readonly unchanged: number;
}

export interface IndexStatus {
  readonly available: boolean;
  readonly path?: string;
  readonly entries?: number;
  readonly reason?: string;
}

export interface SearchIndex {
  search(
    query: string,
    filter: { libraries?: readonly string[] },
    limit: number,
  ): readonly SearchHit[];
  sync(entries: readonly IndexedEntry[]): SyncReport;
  status(): IndexStatus;
  close(): void;
}

export function localIndexDir(): string {
  if (platform() === "win32") {
    const base = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
    return join(base, "pi-dual-mem", "index");
  }
  const base = process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache");
  return join(base, "pi-dual-mem", "index");
}

export function localIndexPath(dataDir: string): string {
  let root = dataDir;
  try {
    root = realpathSync(dataDir);
  } catch {
    root = dataDir;
  }
  const hash = createHash("sha256").update(root).digest("hex").slice(0, 16);
  return join(localIndexDir(), `${hash}.sqlite`);
}

function contentHash(entry: IndexedEntry): string {
  return createHash("sha256")
    .update(`${entry.name}\u0000${entry.description}\u0000${entry.body}`)
    .digest("hex");
}

function removeIndexFiles(path: string): void {
  for (const suffix of [
    "",
    "-wal",
    "-shm",
    "-journal",
    ".tmp.sqlite",
    ".tmp.sqlite-wal",
    ".tmp.sqlite-shm",
  ]) {
    try {
      unlinkSync(path + suffix);
    } catch {
      // Missing file is fine.
    }
  }
}

function createSchema(db: import("node:sqlite").DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS entries(
      id TEXT PRIMARY KEY,
      library TEXT NOT NULL,
      domain TEXT NOT NULL,
      scope TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      body TEXT NOT NULL,
      path TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
      name, description, body,
      content='entries', content_rowid='rowid'
    );
    CREATE TRIGGER IF NOT EXISTS entries_ai AFTER INSERT ON entries BEGIN
      INSERT INTO entries_fts(rowid, name, description, body)
      VALUES (new.rowid, new.name, new.description, new.body);
    END;
    CREATE TRIGGER IF NOT EXISTS entries_ad AFTER DELETE ON entries BEGIN
      INSERT INTO entries_fts(entries_fts, rowid, name, description, body)
      VALUES ('delete', old.rowid, old.name, old.description, old.body);
    END;
    CREATE TRIGGER IF NOT EXISTS entries_au AFTER UPDATE ON entries BEGIN
      INSERT INTO entries_fts(entries_fts, rowid, name, description, body)
      VALUES ('delete', old.rowid, old.name, old.description, old.body);
      INSERT INTO entries_fts(rowid, name, description, body)
      VALUES (new.rowid, new.name, new.description, new.body);
    END;
  `);
}

function escapeFtsTerm(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

/** Open (and validate) the local index. Returns undefined when SQLite/FTS5 is unavailable. */
export function openLocalIndex(dataDir: string): SearchIndex | undefined {
  let DatabaseSync: typeof import("node:sqlite").DatabaseSync;
  try {
    ({ DatabaseSync } = requireNodeSqlite());
  } catch {
    return undefined;
  }
  const path = localIndexPath(dataDir);
  const sourceRoot = (() => {
    try {
      return realpathSync(dataDir);
    } catch {
      return dataDir;
    }
  })();

  let db: import("node:sqlite").DatabaseSync | undefined;
  try {
    mkdirSync(dirname(path), { recursive: true });
    const lockPath = `${path}.lock`;
    try {
      writeFileSync(lockPath, String(process.pid), { flag: "wx" });
    } catch {
      // Another process is rebuilding; stale locks are tolerated and replaced.
      try {
        writeFileSync(lockPath, String(process.pid));
      } catch {
        // Ignore: index remains usable or rebuilds on next call.
      }
    }
    let valid = false;
    if (existsSync(path)) {
      try {
        db = new DatabaseSync(path);
        const version = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get() as
          | { value?: string }
          | undefined;
        const root = db.prepare("SELECT value FROM meta WHERE key='source_root'").get() as
          | { value?: string }
          | undefined;
        valid = version?.value === SCHEMA_VERSION && root?.value === sourceRoot;
        if (!valid) {
          db.close();
          db = undefined;
        }
      } catch {
        try {
          db?.close();
        } catch {
          // Ignore.
        }
        db = undefined;
      }
    }
    if (!valid) {
      removeIndexFiles(path);
      db = new DatabaseSync(path);
      createSchema(db);
      db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version', ?)").run(
        SCHEMA_VERSION,
      );
      db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('source_root', ?)").run(sourceRoot);
      db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('built_at', ?)").run(
        String(Date.now()),
      );
    } else {
      if (db === undefined) throw new Error("index database unavailable");
      createSchema(db);
    }
    try {
      unlinkSync(lockPath);
    } catch {
      // Ignore.
    }
  } catch {
    try {
      db?.close();
    } catch {
      // Ignore.
    }
    return undefined;
  }

  if (db === undefined) return undefined;
  const database = db;
  return {
    search(query, filter, limit) {
      const terms = query
        .toLowerCase()
        .split(/[\s,.;:!?()[\]{}"'`]+/u)
        .map((term) => term.trim())
        .filter((term) => term.length > 0);
      if (terms.length === 0) return [];
      const match = terms.map(escapeFtsTerm).join(" OR ");
      const libraries = filter.libraries;
      const params: (string | number)[] = [match];
      let sql = `SELECT entries.id AS id, bm25(entries_fts) AS rank
        FROM entries_fts JOIN entries ON entries.rowid = entries_fts.rowid
        WHERE entries_fts MATCH ?`;
      if (libraries !== undefined && libraries.length > 0) {
        sql += ` AND entries.library IN (${libraries.map(() => "?").join(",")})`;
        params.push(...libraries);
      }
      sql += " ORDER BY rank LIMIT ?";
      params.push(Math.max(1, Math.floor(limit)));
      const rows = database.prepare(sql).all(...params) as { id: string; rank: number }[];
      return rows.map((row) => ({ id: row.id, score: -row.rank }));
    },
    sync(entries) {
      let added = 0;
      let updated = 0;
      let removed = 0;
      let unchanged = 0;
      const existing = new Map<string, string>();
      const rows = database.prepare("SELECT id, content_hash FROM entries").all() as {
        id: string;
        content_hash: string;
      }[];
      for (const row of rows) existing.set(row.id, row.content_hash);
      const wanted = new Set(entries.map((entry) => entry.id));
      const deleteStmt = database.prepare("DELETE FROM entries WHERE id = ?");
      for (const id of existing.keys()) {
        if (!wanted.has(id)) {
          deleteStmt.run(id);
          removed += 1;
        }
      }
      const insertStmt = database.prepare(
        `INSERT INTO entries(id, library, domain, scope, name, description, body, path, content_hash, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const updateStmt = database.prepare(
        `UPDATE entries SET library=?, domain=?, scope=?, name=?, description=?, body=?, path=?, content_hash=?, updated_at=? WHERE id=?`,
      );
      for (const entry of entries) {
        const hash = contentHash(entry);
        const previous = existing.get(entry.id);
        if (previous === hash) {
          unchanged += 1;
          continue;
        }
        const values = [
          entry.library,
          entry.domain,
          entry.scope,
          entry.name,
          entry.description,
          entry.body,
          entry.path,
          hash,
          entry.updatedAt,
        ];
        if (previous === undefined) {
          insertStmt.run(entry.id, ...values);
          added += 1;
        } else {
          updateStmt.run(...values, entry.id);
          updated += 1;
        }
      }
      database
        .prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('built_at', ?)")
        .run(String(Date.now()));
      return { added, updated, removed, unchanged };
    },
    status() {
      const count = database.prepare("SELECT COUNT(*) AS count FROM entries").get() as {
        count: number;
      };
      return { available: true, path, entries: Number(count.count) };
    },
    close() {
      database.close();
    },
  };
}

function requireNodeSqlite(): typeof import("node:sqlite") {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
}

/** Remove a corrupt or unwanted index file. */
export function removeLocalIndex(dataDir: string): void {
  removeIndexFiles(localIndexPath(dataDir));
}

/** List index files under the cache directory (for tests and doctor). */
export function listLocalIndexFiles(): string[] {
  const dir = localIndexDir();
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".sqlite") || name.includes(".sqlite-"));
  } catch {
    return [];
  }
}
