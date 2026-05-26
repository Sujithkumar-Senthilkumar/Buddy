/**
 * Buddy Embeddings — Shared Types
 *
 * All types used across the Phase 7 embedding system.
 */

// ============================================================================
// Embedding Result
// ============================================================================

export interface EmbeddingResult {
  text: string;
  embedding: number[];
  dimensions: number;
  model: string;
  computedAt: Date;
}

// ============================================================================
// Chunking
// ============================================================================

export type ChunkStrategy = 'sentence' | 'paragraph' | 'fixed';

export interface ChunkOptions {
  /** Max tokens per chunk. 1 token ≈ 4 characters. Default: 512 */
  maxTokens: number;
  /** Overlap in tokens between consecutive chunks. Default: 50 */
  overlap: number;
  /** Splitting strategy. Default: 'fixed' */
  strategy: ChunkStrategy;
}

// ============================================================================
// Service Config
// ============================================================================

export interface EmbeddingServiceConfig {
  /** HuggingFace model ID. Default: 'Xenova/all-MiniLM-L6-v2' */
  model: string;
  /** Output vector dimensions. Default: 384 */
  dimensions: number;
  /** Enable disk + in-memory cache. Default: true */
  cacheEnabled: boolean;
  /** Directory for persistent cache files. Default: '.buddy/cache/embeddings' */
  cachePath: string;
  /** How many texts to embed per batch call. Default: 32 */
  batchSize: number;
}

import { getBuddyDir } from '../utils/workspace-root.js';

export const DEFAULT_EMBEDDING_CONFIG: EmbeddingServiceConfig = {
  model: 'Xenova/all-MiniLM-L6-v2',
  dimensions: 384,
  cacheEnabled: true,
  get cachePath() { return getBuddyDir('cache/embeddings'); },
  batchSize: 32,
};

// ============================================================================
// Stats
// ============================================================================

export interface EmbeddingStats {
  totalEmbedded: number;
  cacheHits: number;
  cacheMisses: number;
  /** Average milliseconds per embedding (cache misses only) */
  avgComputeMs: number;
  modelLoaded: boolean;
  model: string;
}

export interface CacheStats {
  hits: number;
  misses: number;
  /** In-memory cache size */
  memSize: number;
  /** Number of files written to disk */
  diskEntries: number;
}
