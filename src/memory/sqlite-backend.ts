/**
 * Buddy Memory — SQLite Backend
 *
 * Structured memory storage using better-sqlite3.
 * Handles: ID lookups, filter queries, full-text search (FTS5).
 * Does NOT handle vector search — that's LanceDB's job.
 *
 * Schema:
 *   memories table   — all memory fields (no vectors stored here)
 *   memories_fts     — FTS5 virtual table for fast text search
 *   memory_edges     — used by MemoryGraph for causal relationships
 *
 * All better-sqlite3 calls are synchronous; wrapped in async for the
 * MemoryBackend interface so callers can treat all backends uniformly.
 */

import { createRequire } from 'node:module';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Memory, MemoryQuery, MemorySearchResult, MemoryBackend } from './types.js';
import { getBuddyDir } from '../utils/workspace-root.js';

// Load better-sqlite3 via createRequire (CJS module from ESM bundle).
// Everything now runs in the single extension host process (Electron ABI 140).
// prebuild:extension copies better_sqlite3_140.node → better_sqlite3.node.
const _req = createRequire(import.meta.url);
let _rawDb: typeof import('better-sqlite3') | null = null;
try {
  _rawDb = _req('better-sqlite3') as typeof import('better-sqlite3');
} catch {
  // Binary ABI mismatch on first run (before prebuild copies 140 binary).
  // SQLiteBackend will throw a clear error in initialize() instead of crashing the whole bundle.
  _rawDb = null;
}

// better-sqlite3 exports the constructor as the default export in CJS;
// unwrap .default if present (some bundler paths wrap it).
const DatabaseCtor: ((path: string, opts?: import('better-sqlite3').Options) => import('better-sqlite3').Database) | null =
  _rawDb == null ? null :
  (typeof (_rawDb as unknown as { default?: unknown }).default === 'function'
    ? (_rawDb as unknown as { default: unknown }).default
    : _rawDb) as unknown as (p: string) => import('better-sqlite3').Database;

// ============================================================================
// Row types (SQLite representation)
// ============================================================================

interface MemoryRow {
  id: string;
  content: string;
  type: string;
  agent_id: string | null;
  namespace: string | null;
  tier: string | null;
  timestamp: number;
  expires_at: number | null;
  access_count: number;
  last_accessed_at: number | null;
  metadata: string | null;
}

// ============================================================================
// Helpers
// ============================================================================

function rowToMemory(row: MemoryRow): Memory {
  return {
    id: row.id,
    content: row.content,
    type: row.type as Memory['type'],
    agentId: row.agent_id ?? undefined,
    namespace: row.namespace ?? undefined,
    tier: (row.tier as Memory['tier']) ?? undefined,
    timestamp: new Date(row.timestamp),
    expiresAt: row.expires_at != null ? new Date(row.expires_at) : undefined,
    accessCount: row.access_count,
    lastAccessedAt: row.last_accessed_at != null ? new Date(row.last_accessed_at) : undefined,
    metadata: row.metadata ? (JSON.parse(row.metadata) as Record<string, unknown>) : undefined,
  };
}

function memoryToRow(mem: Memory): Omit<MemoryRow, 'access_count'> & { access_count: number } {
  return {
    id: mem.id,
    content: mem.content,
    type: mem.type,
    agent_id: mem.agentId ?? null,
    namespace: mem.namespace ?? null,
    tier: mem.tier ?? null,
    timestamp: mem.timestamp.getTime(),
    expires_at: mem.expiresAt?.getTime() ?? null,
    access_count: mem.accessCount ?? 0,
    last_accessed_at: mem.lastAccessedAt?.getTime() ?? null,
    metadata: mem.metadata ? JSON.stringify(mem.metadata) : null,
  };
}

// ============================================================================
// SQLiteBackend
// ============================================================================

export class SQLiteBackend implements MemoryBackend {
  private db!: import('better-sqlite3').Database;
  private readonly dbPath: string;

  constructor(dbPath?: string) {
    this.dbPath = resolve(dbPath ?? getBuddyDir('memory/buddy.db'));
  }

  async initialize(): Promise<void> {
    if (!DatabaseCtor) {
      throw new Error(
        'better-sqlite3 binary not loaded (ABI mismatch). ' +
        'Close the Extension Development Host, run `pnpm build:extension`, then reopen.',
      );
    }
    const dir = dirname(this.dbPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

    this.db = DatabaseCtor(this.dbPath);
    // WAL mode: faster writes, safe concurrent reads
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id              TEXT PRIMARY KEY,
        content         TEXT NOT NULL,
        type            TEXT NOT NULL,
        agent_id        TEXT,
        namespace       TEXT,
        tier            TEXT,
        timestamp       INTEGER NOT NULL,
        expires_at      INTEGER,
        access_count    INTEGER NOT NULL DEFAULT 0,
        last_accessed_at INTEGER,
        metadata        TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_mem_agent     ON memories(agent_id);
      CREATE INDEX IF NOT EXISTS idx_mem_namespace ON memories(namespace);
      CREATE INDEX IF NOT EXISTS idx_mem_type      ON memories(type);
      CREATE INDEX IF NOT EXISTS idx_mem_timestamp ON memories(timestamp);
      CREATE INDEX IF NOT EXISTS idx_mem_expires   ON memories(expires_at);

      -- Full-text search over content
      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts
        USING fts5(content, content='memories', content_rowid='rowid');

      -- FTS triggers to keep index in sync
      CREATE TRIGGER IF NOT EXISTS memories_fts_insert
        AFTER INSERT ON memories BEGIN
          INSERT INTO memories_fts(rowid, content) VALUES (new.rowid, new.content);
        END;

      CREATE TRIGGER IF NOT EXISTS memories_fts_delete
        AFTER DELETE ON memories BEGIN
          INSERT INTO memories_fts(memories_fts, rowid, content)
            VALUES ('delete', old.rowid, old.content);
        END;

      CREATE TRIGGER IF NOT EXISTS memories_fts_update
        AFTER UPDATE ON memories BEGIN
          INSERT INTO memories_fts(memories_fts, rowid, content)
            VALUES ('delete', old.rowid, old.content);
          INSERT INTO memories_fts(rowid, content) VALUES (new.rowid, new.content);
        END;

      -- Memory graph edges (used by MemoryGraph)
      CREATE TABLE IF NOT EXISTS memory_edges (
        from_id   TEXT NOT NULL,
        to_id     TEXT NOT NULL,
        relation  TEXT NOT NULL DEFAULT 'related',
        created_at INTEGER NOT NULL,
        PRIMARY KEY (from_id, to_id, relation)
      );
      CREATE INDEX IF NOT EXISTS idx_edge_from ON memory_edges(from_id);
      CREATE INDEX IF NOT EXISTS idx_edge_to   ON memory_edges(to_id);
    `);
  }

  async close(): Promise<void> {
    this.db?.close();
  }

  // ============================================================================
  // CRUD
  // ============================================================================

  async store(memory: Memory): Promise<Memory> {
    const row = memoryToRow(memory);
    this.db
      .prepare(`
        INSERT OR REPLACE INTO memories
          (id, content, type, agent_id, namespace, tier, timestamp,
           expires_at, access_count, last_accessed_at, metadata)
        VALUES
          (@id, @content, @type, @agent_id, @namespace, @tier, @timestamp,
           @expires_at, @access_count, @last_accessed_at, @metadata)
      `)
      .run(row);
    return memory;
  }

  async retrieve(id: string): Promise<Memory | undefined> {
    const row = this.db
      .prepare('SELECT * FROM memories WHERE id = ?')
      .get(id) as MemoryRow | undefined;

    if (!row) return undefined;

    // Update access tracking
    this.db
      .prepare('UPDATE memories SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?')
      .run(Date.now(), id);

    return rowToMemory(row);
  }

  async update(memory: Memory): Promise<void> {
    const row = memoryToRow(memory);
    this.db
      .prepare(`
        UPDATE memories SET
          content = @content, type = @type, agent_id = @agent_id,
          namespace = @namespace, tier = @tier, timestamp = @timestamp,
          expires_at = @expires_at, access_count = @access_count,
          last_accessed_at = @last_accessed_at, metadata = @metadata
        WHERE id = @id
      `)
      .run(row);
  }

  async delete(id: string): Promise<void> {
    this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
  }

  // ============================================================================
  // Query (SQL filter)
  // ============================================================================

  async query(q: MemoryQuery): Promise<Memory[]> {
    const conditions: string[] = ['1=1'];
    const params: (string | number)[] = [];

    if (q.agentId) {
      conditions.push('agent_id = ?');
      params.push(q.agentId);
    }
    if (q.namespace) {
      conditions.push('namespace = ?');
      params.push(q.namespace);
    }
    if (q.type) {
      conditions.push('type = ?');
      params.push(q.type);
    }
    if (q.tier) {
      conditions.push('tier = ?');
      params.push(q.tier);
    }
    if (q.timeRange) {
      conditions.push('timestamp >= ? AND timestamp <= ?');
      params.push(q.timeRange.start.getTime(), q.timeRange.end.getTime());
    }

    // Exclude expired entries
    conditions.push('(expires_at IS NULL OR expires_at > ?)');
    params.push(Date.now());

    const limit = q.limit ?? 20;
    const offset = q.offset ?? 0;

    const rows = this.db
      .prepare(
        `SELECT * FROM memories
         WHERE ${conditions.join(' AND ')}
         ORDER BY timestamp DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as MemoryRow[];

    return rows.map(rowToMemory);
  }

  // ============================================================================
  // Full-text search
  // ============================================================================

  async textSearch(query: string, limit = 10): Promise<Memory[]> {
    // Sanitize FTS query — escape special FTS5 characters
    const safe = query.replace(/["*^]/g, ' ').trim();
    if (!safe) return [];

    const rows = this.db
      .prepare(`
        SELECT m.* FROM memories m
        JOIN memories_fts f ON m.rowid = f.rowid
        WHERE memories_fts MATCH ?
          AND (m.expires_at IS NULL OR m.expires_at > ?)
        ORDER BY rank
        LIMIT ?
      `)
      .all(safe, Date.now(), limit) as MemoryRow[];

    return rows.map(rowToMemory);
  }

  // ============================================================================
  // Vector search stub (not implemented — LanceDB handles this)
  // ============================================================================

  async vectorSearch(
    _embedding: number[],
    _k: number,
  ): Promise<MemorySearchResult[]> {
    // SQLite does not do vector search. Use LanceDBBackend or HybridBackend.
    return [];
  }

  // ============================================================================
  // Bulk operations
  // ============================================================================

  async clearAgent(agentId: string): Promise<void> {
    this.db.prepare('DELETE FROM memories WHERE agent_id = ?').run(agentId);
  }

  async deleteExpired(): Promise<number> {
    const result = this.db
      .prepare('DELETE FROM memories WHERE expires_at IS NOT NULL AND expires_at <= ?')
      .run(Date.now());
    return result.changes;
  }

  async deleteByNamespace(namespace: string): Promise<number> {
    const result = this.db
      .prepare('DELETE FROM memories WHERE namespace = ?')
      .run(namespace);
    return result.changes;
  }

  getCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM memories').get() as { cnt: number };
    return row.cnt;
  }

  getDb(): import('better-sqlite3').Database {
    return this.db;
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createSQLiteBackend(dbPath?: string): SQLiteBackend {
  return new SQLiteBackend(dbPath);
}
