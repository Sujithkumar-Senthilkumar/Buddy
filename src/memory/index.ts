/**
 * Buddy Memory System — Public API (Phase 6)
 *
 * Primary export for Phase 2 tools and all future phases:
 *   getHybridBackend()   — singleton, initialized on first use
 *   generateMemoryId()   — UUID-style id for new memories
 */

export { HybridBackend, createHybridBackend, getHybridBackend, generateMemoryId } from './hybrid-backend.js';
export { SQLiteBackend, createSQLiteBackend } from './sqlite-backend.js';
export { LanceDBBackend, createLanceDBBackend } from './lancedb-backend.js';
export { HnswIndex, createHnswIndex } from './hnsw-index.js';
export { CacheManager, createCacheManager } from './cache-manager.js';
export { MemoryGraph, createMemoryGraph } from './memory-graph.js';
export { Consolidator, createConsolidator } from './consolidator.js';
export type {
  Memory,
  MemoryType,
  MemoryNamespace,
  MemoryTier,
  MemoryQuery,
  MemorySearchResult,
  MemoryBackend,
  HybridSearchOptions,
  MemoryStats,
} from './types.js';
