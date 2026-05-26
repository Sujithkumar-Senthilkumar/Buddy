/**
 * Buddy Memory — LanceDB Backend
 *
 * Vector memory storage using @lancedb/lancedb (Rust-backed, embedded).
 * Handles: ANN vector search (approximate nearest neighbour).
 * Does NOT handle structured filtering — that's SQLite's job.
 *
 * Table schema:
 *   id        TEXT
 *   content   TEXT
 *   type      TEXT
 *   agent_id  TEXT
 *   namespace TEXT
 *   timestamp FLOAT (epoch ms)
 *   vector    FIXED_SIZE_LIST<FLOAT32>[384]
 *
 * LanceDB returns _distance (L2). We convert to cosine-style similarity
 * score with: similarity = 1 / (1 + distance)  (maps [0,∞) → (0,1]).
 *
 * Storage: .buddy/memory/vectors/
 */

import * as lancedb from '@lancedb/lancedb';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Memory, MemoryQuery, MemorySearchResult, MemoryBackend } from './types.js';
import { getBuddyDir } from '../utils/workspace-root.js';

// ============================================================================
// Constants
// ============================================================================

const TABLE_NAME = 'memories';
const VECTOR_DIMS = 384;

// ============================================================================
// Row type stored in LanceDB
// ============================================================================

interface VectorRow {
  id: string;
  content: string;
  type: string;
  agent_id: string;
  namespace: string;
  timestamp: number;
  vector: number[];
}

// ============================================================================
// LanceDBBackend
// ============================================================================

export class LanceDBBackend implements MemoryBackend {
  private db!: lancedb.Connection;
  private table!: lancedb.Table;
  private readonly storePath: string;
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  constructor(storePath?: string) {
    this.storePath = resolve(storePath ?? getBuddyDir('memory/vectors'));
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    // Prevent concurrent initializations from racing
    if (this.initPromise) return this.initPromise;
    this.initPromise = this._doInit();
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async _doInit(): Promise<void> {
    if (this.initialized) return;

    if (!existsSync(this.storePath)) {
      mkdirSync(this.storePath, { recursive: true });
    }

    this.db = await lancedb.connect(this.storePath);

    const tables = await this.db.tableNames();
    if (tables.includes(TABLE_NAME)) {
      this.table = await this.db.openTable(TABLE_NAME);
    } else {
      // Create table with a zero-vector seed row (deleted immediately)
      const seed: VectorRow[] = [
        {
          id: '__seed__',
          content: '',
          type: 'fact',
          agent_id: '',
          namespace: '',
          timestamp: 0,
          vector: new Array<number>(VECTOR_DIMS).fill(0),
        },
      ];
      try {
        this.table = await this.db.createTable(TABLE_NAME, seed as unknown as Record<string, unknown>[]);
        await this.table.delete(`id = '__seed__'`);
      } catch (err: unknown) {
        // Another process may have created the table between our tableNames() check
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('already exists')) {
          this.table = await this.db.openTable(TABLE_NAME);
        } else {
          throw err;
        }
      }
    }

    this.initialized = true;
  }

  async close(): Promise<void> {
    // LanceDB connections don't need explicit close
    this.initialized = false;
  }

  // ============================================================================
  // Store
  // ============================================================================

  async store(memory: Memory): Promise<Memory> {
    // Only store if the memory has a valid embedding
    if (!memory.embedding || memory.embedding.length !== VECTOR_DIMS) {
      return memory;
    }

    // Delete existing row first (upsert: LanceDB has no native upsert)
    try {
      await this.table.delete(`id = '${memory.id}'`);
    } catch {
      // Row may not exist yet — that's fine
    }

    const row: VectorRow = {
      id: memory.id,
      content: memory.content,
      type: memory.type,
      agent_id: memory.agentId ?? '',
      namespace: memory.namespace ?? '',
      timestamp: memory.timestamp.getTime(),
      vector: memory.embedding,
    };

    await this.table.add([row] as unknown as Record<string, unknown>[]);
    return memory;
  }

  // ============================================================================
  // Vector Search (ANN)
  // ============================================================================

  async vectorSearch(
    embedding: number[],
    k = 10,
    filter?: MemoryQuery,
  ): Promise<MemorySearchResult[]> {
    let query = this.table.vectorSearch(embedding).limit(k);

    // Apply post-filter via LanceDB's SQL-like filter (pre-filter reduces candidates)
    const filterParts: string[] = [];
    if (filter?.agentId)   filterParts.push(`agent_id = '${filter.agentId}'`);
    if (filter?.namespace) filterParts.push(`namespace = '${filter.namespace}'`);
    if (filter?.type)      filterParts.push(`type = '${filter.type}'`);

    if (filterParts.length > 0) {
      query = query.filter(filterParts.join(' AND '));
    }

    let rows: Array<Record<string, unknown>>;
    try {
      rows = await query.toArray();
    } catch {
      // Table may be empty — return empty result
      return [];
    }

    return rows.map(row => {
      const distance = (row['_distance'] as number) ?? 0;
      // Convert L2 distance to similarity score in [0, 1]
      const similarity = 1 / (1 + distance);

      return {
        id: row['id'] as string,
        content: row['content'] as string,
        type: (row['type'] as Memory['type']) ?? 'fact',
        agentId: (row['agent_id'] as string) || undefined,
        namespace: (row['namespace'] as string) || undefined,
        timestamp: new Date(row['timestamp'] as number),
        similarity,
      } satisfies MemorySearchResult;
    });
  }

  // ============================================================================
  // Stubs for MemoryBackend interface (SQLite handles these)
  // ============================================================================

  async retrieve(id: string): Promise<Memory | undefined> {
    try {
      const rows = await this.table.query().filter(`id = '${id}'`).toArray();
      if (rows.length === 0) return undefined;
      const row = rows[0];
      return {
        id: row['id'] as string,
        content: row['content'] as string,
        type: (row['type'] as Memory['type']) ?? 'fact',
        agentId: (row['agent_id'] as string) || undefined,
        namespace: (row['namespace'] as string) || undefined,
        timestamp: new Date(row['timestamp'] as number),
        similarity: undefined,
      } as Memory;
    } catch {
      return undefined;
    }
  }

  async update(memory: Memory): Promise<void> {
    // Re-store overwrites the vector
    await this.store(memory);
  }

  async delete(id: string): Promise<void> {
    try {
      await this.table.delete(`id = '${id}'`);
    } catch {
      // Not found — no-op
    }
  }

  async query(_query: MemoryQuery): Promise<Memory[]> {
    // Structured querying belongs to SQLite — not implemented here
    return [];
  }

  async clearAgent(agentId: string): Promise<void> {
    try {
      await this.table.delete(`agent_id = '${agentId}'`);
    } catch {
      // Empty table or agent not found — no-op
    }
  }

  // ============================================================================
  // Index management (delegate to HnswIndex)
  // ============================================================================

  async getRowCount(): Promise<number> {
    try {
      const rows = await this.table.countRows();
      return rows;
    } catch {
      return 0;
    }
  }

  getTable(): lancedb.Table {
    return this.table;
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createLanceDBBackend(storePath?: string): LanceDBBackend {
  return new LanceDBBackend(storePath);
}
