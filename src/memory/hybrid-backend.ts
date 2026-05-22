/**
 * Buddy Memory — Hybrid Backend
 *
 * The main memory system entry point. Combines:
 *   SQLiteBackend    — structured storage, filter queries, FTS
 *   LanceDBBackend   — vector storage, ANN semantic search
 *   EmbeddingService — Phase 7: text → 384-dim vector
 *   CacheManager     — in-memory LRU for hot reads
 *   HnswIndex        — manages LanceDB index lifecycle
 *
 * All writes go to SQLite (always) + LanceDB (if embeddable).
 * Reads route to whichever backend is most efficient:
 *   retrieve(id)         → Cache → SQLite  (O(1))
 *   query(filter)        → SQLite           (indexed SQL)
 *   hybridSearch(text)   → LanceDB ANN → SQL post-filter
 *   textSearch(query)    → SQLite FTS5
 *
 * Mirrors Ruflo's agentdb pattern:
 *   Ruflo: agentdb_hierarchical-store / agentdb_semantic-route / memory_search
 *   Buddy: hybridBackend.store() / hybridBackend.hybridSearch()
 */

import { randomBytes } from 'node:crypto';
import { SQLiteBackend, createSQLiteBackend } from './sqlite-backend.js';
import { LanceDBBackend, createLanceDBBackend } from './lancedb-backend.js';
import { HnswIndex, createHnswIndex } from './hnsw-index.js';
import { getEmbeddingService } from '../embeddings/index.js';
import type { EmbeddingService } from '../embeddings/index.js';
import type {
  Memory,
  MemoryQuery,
  MemorySearchResult,
  MemoryBackend,
  HybridSearchOptions,
  MemoryStats,
} from './types.js';

// ============================================================================
// HybridBackend
// ============================================================================

export class HybridBackend implements MemoryBackend {
  private readonly sqlite: SQLiteBackend;
  private readonly lancedb: LanceDBBackend;
  private readonly embedder: EmbeddingService;
  private readonly hnswIndex: HnswIndex;

  /** Simple in-memory retrieval cache (id → Memory) */
  private readonly retrieveCache = new Map<string, { value: Memory; expiresAt: number }>();
  private readonly CACHE_TTL = 60_000; // 1 minute
  private readonly CACHE_MAX = 500;

  private initialized = false;
  private initPromise: Promise<void> | null = null;

  constructor(
    sqlite: SQLiteBackend,
    lancedb: LanceDBBackend,
    embedder: EmbeddingService,
    hnswIndex: HnswIndex,
  ) {
    this.sqlite = sqlite;
    this.lancedb = lancedb;
    this.embedder = embedder;
    this.hnswIndex = hnswIndex;
  }

  // ============================================================================
  // Lifecycle
  // ============================================================================

  async initialize(): Promise<void> {
    if (this.initialized) return;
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
    await Promise.all([this.sqlite.initialize(), this.lancedb.initialize()]);
    // Warm the embedding model so first store() isn't slow
    await this.embedder.warmup();
    this.initialized = true;
  }

  /** Lazy-init guard — call at the top of every public method. */
  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) await this.initialize();
  }

  async close(): Promise<void> {
    await Promise.all([this.sqlite.close(), this.lancedb.close()]);
    this.initialized = false;
  }

  // ============================================================================
  // Write path
  // ============================================================================

  /**
   * Store a memory.
   * Auto-embeds the content if no embedding is provided.
   * Writes to SQLite (always) and LanceDB (if embedding available).
   */
  async store(memory: Memory): Promise<Memory> {
    await this.ensureInitialized();
    // Auto-embed if missing
    if (!memory.embedding || memory.embedding.length === 0) {
      try {
        memory.embedding = await this.embedder.embed(memory.content);
      } catch {
        // Embedding failed — store without vector (SQLite still works)
      }
    }

    // Always persist to SQLite
    await this.sqlite.store(memory);

    // Persist to LanceDB if we have a valid embedding
    if (memory.embedding && memory.embedding.length > 0) {
      await this.lancedb.store(memory);

      // Build HNSW index when threshold is reached
      const table = this.lancedb.getTable();
      if (await this.hnswIndex.needsIndex(table)) {
        await this.hnswIndex.buildIndex(table);
      }
    }

    // Invalidate cache
    this.retrieveCache.delete(memory.id);

    return memory;
  }

  async update(memory: Memory): Promise<void> {
    await this.ensureInitialized();
    // Re-embed on content change
    if (!memory.embedding || memory.embedding.length === 0) {
      try {
        memory.embedding = await this.embedder.embed(memory.content);
      } catch {
        // Non-fatal
      }
    }
    await this.sqlite.update(memory);
    await this.lancedb.update(memory);
    this.retrieveCache.delete(memory.id);
  }

  async delete(id: string): Promise<void> {
    await this.ensureInitialized();
    await Promise.all([this.sqlite.delete(id), this.lancedb.delete(id)]);
    this.retrieveCache.delete(id);
  }

  // ============================================================================
  // Read path
  // ============================================================================

  /**
   * Retrieve a single memory by ID.
   * Checks in-memory cache first, then SQLite.
   */
  async retrieve(id: string): Promise<Memory | undefined> {
    await this.ensureInitialized();
    // L1: in-memory cache
    const cached = this.retrieveCache.get(id);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    // L2: SQLite (primary source of truth)
    const memory = await this.sqlite.retrieve(id);
    if (memory) this.cacheSet(id, memory);
    return memory;
  }

  /**
   * Structured filter query — delegates to SQLite.
   * E.g. all memories from agent 'coder' in namespace 'auth'.
   */
  async query(q: MemoryQuery): Promise<Memory[]> {
    await this.ensureInitialized();
    return this.sqlite.query(q);
  }

  /**
   * Pure vector search — delegates to LanceDB.
   */
  async vectorSearch(
    embedding: number[],
    k: number,
    filter?: MemoryQuery,
  ): Promise<MemorySearchResult[]> {
    await this.ensureInitialized();
    return this.lancedb.vectorSearch(embedding, k, filter);
  }

  // ============================================================================
  // Hybrid search (the main semantic search API)
  // ============================================================================

  /**
   * Best-of-both search:
   *   1. Embed the text query (Phase 7)
   *   2. ANN search in LanceDB → candidate set
   *   3. Post-filter by MemoryQuery fields (agentId, namespace, type)
   *   4. Re-rank by similarity score
   *   5. Return top-k
   *
   * Mirrors Ruflo's SmartRetrieval pipeline:
   *   embed → HNSW → filter → MMR/recency rerank
   */
  async hybridSearch(
    textQuery: string,
    options: HybridSearchOptions = {},
  ): Promise<MemorySearchResult[]> {
    await this.ensureInitialized();
    const k = options.k ?? 10;
    const multiplier = options.candidateMultiplier ?? 2;
    const minSim = options.minSimilarity ?? 0;
    const filter = options.filter;

    // Step 1: embed the query
    let embedding: number[];
    try {
      embedding = await this.embedder.embed(textQuery);
    } catch {
      // Embedding failed — fall back to FTS
      return this.textSearchAsResults(textQuery, k);
    }

    // Step 2: ANN search (fetch more candidates than needed for post-filtering)
    const candidates = await this.lancedb.vectorSearch(embedding, k * multiplier, filter);

    // Step 3: apply similarity threshold
    let results = candidates.filter(r => r.similarity >= minSim);

    // Step 4: re-rank by similarity (LanceDB already returns sorted by distance,
    // but post-filtering may have changed order)
    results.sort((a, b) => b.similarity - a.similarity);

    return results.slice(0, k);
  }

  /**
   * Full-text search via SQLite FTS5.
   * Useful when LanceDB is empty or embeddings aren't available.
   */
  async textSearch(query: string, limit = 10): Promise<Memory[]> {
    return this.sqlite.textSearch(query, limit);
  }

  // ============================================================================
  // Utility
  // ============================================================================

  async clearAgent(agentId: string): Promise<void> {
    await Promise.all([
      this.sqlite.clearAgent(agentId),
      this.lancedb.clearAgent(agentId),
    ]);
  }

  async getStats(): Promise<MemoryStats> {
    const all = await this.sqlite.query({ limit: 10_000 });
    const byNamespace: Record<string, number> = {};
    const byType: Record<string, number> = {};
    const byTier: Record<string, number> = {};

    let oldest: Date | undefined;
    let newest: Date | undefined;

    for (const m of all) {
      if (m.namespace) byNamespace[m.namespace] = (byNamespace[m.namespace] ?? 0) + 1;
      byType[m.type] = (byType[m.type] ?? 0) + 1;
      if (m.tier) byTier[m.tier] = (byTier[m.tier] ?? 0) + 1;
      if (!oldest || m.timestamp < oldest) oldest = m.timestamp;
      if (!newest || m.timestamp > newest) newest = m.timestamp;
    }

    const vectorizedCount = await this.lancedb.getRowCount();

    return {
      totalMemories: this.sqlite.getCount(),
      byNamespace,
      byType,
      byTier,
      oldestMemory: oldest,
      newestMemory: newest,
      vectorizedCount,
    };
  }

  // ============================================================================
  // Private helpers
  // ============================================================================

  private cacheSet(id: string, memory: Memory): void {
    if (this.retrieveCache.size >= this.CACHE_MAX) {
      // Evict oldest entry
      const firstKey = this.retrieveCache.keys().next().value;
      if (firstKey) this.retrieveCache.delete(firstKey);
    }
    this.retrieveCache.set(id, { value: memory, expiresAt: Date.now() + this.CACHE_TTL });
  }

  private async textSearchAsResults(query: string, limit: number): Promise<MemorySearchResult[]> {
    const memories = await this.sqlite.textSearch(query, limit);
    return memories.map(m => ({ ...m, similarity: 0.5 }));
  }

  /** Access the SQLite backend directly (used by Consolidator) */
  getSQLite(): SQLiteBackend { return this.sqlite; }

  /** Access the LanceDB backend directly (used by Consolidator) */
  getLanceDB(): LanceDBBackend { return this.lancedb; }
}

// ============================================================================
// ID generator
// ============================================================================

export function generateMemoryId(): string {
  return `mem-${Date.now()}-${randomBytes(4).toString('hex')}`;
}

// ============================================================================
// Factory
// ============================================================================

export interface HybridBackendOptions {
  dbPath?: string;
  vectorPath?: string;
  embedder?: EmbeddingService;
}

export function createHybridBackend(options: HybridBackendOptions = {}): HybridBackend {
  const sqlite = createSQLiteBackend(options.dbPath);
  const lancedb = createLanceDBBackend(options.vectorPath);
  const embedder = options.embedder ?? getEmbeddingService();
  const hnswIndex = createHnswIndex();
  return new HybridBackend(sqlite, lancedb, embedder, hnswIndex);
}

// ============================================================================
// Singleton
// ============================================================================

let _instance: HybridBackend | null = null;

export function getHybridBackend(options?: HybridBackendOptions): HybridBackend {
  if (!_instance) {
    _instance = createHybridBackend(options);
  }
  return _instance;
}
