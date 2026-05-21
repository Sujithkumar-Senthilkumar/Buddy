/**
 * Buddy Embeddings — Embedding Service
 *
 * Main entry point for all embedding operations.
 * Wires together TransformersLoader + PersistentCache + TextChunker.
 *
 * Usage:
 *   const service = createEmbeddingService()
 *   const vector  = await service.embed('JWT auth tokens')      // → number[384]
 *   const sim     = await service.similarity('auth', 'login')   // → 0.87
 *
 * Used by Phase 6 HybridBackend:
 *   const embedding = await embeddingService.embed(memory.content)
 *   await lancedb.store({ ...memory, embedding })
 */

import {
  TransformersLoader,
  createTransformersLoader,
  getGlobalLoader,
} from './transformers-loader.js';
import { PersistentCache, createPersistentCache } from './persistent-cache.js';
import { TextChunker, createTextChunker } from './chunking.js';
import { cosineSimilarity, averageEmbeddings } from './normalization.js';
import type {
  EmbeddingResult,
  EmbeddingServiceConfig,
  EmbeddingStats,
  ChunkOptions,
} from './types.js';
import { DEFAULT_EMBEDDING_CONFIG } from './types.js';

// ============================================================================
// EmbeddingService
// ============================================================================

export class EmbeddingService {
  private readonly loader: TransformersLoader;
  private readonly cache: PersistentCache;
  private readonly chunker: TextChunker;
  private readonly config: EmbeddingServiceConfig;

  private readonly _stats = {
    totalEmbedded: 0,
    cacheHits: 0,
    cacheMisses: 0,
    totalComputeMs: 0,
  };

  constructor(
    loader: TransformersLoader,
    cache: PersistentCache,
    chunker: TextChunker,
    config: EmbeddingServiceConfig,
  ) {
    this.loader = loader;
    this.cache = cache;
    this.chunker = chunker;
    this.config = config;
  }

  // ============================================================================
  // Core: single text
  // ============================================================================

  /**
   * Embed a single text string.
   * Returns a 384-dim float array.
   * Checks cache first; computes and caches on miss.
   */
  async embed(text: string): Promise<number[]> {
    const key = text.trim();
    if (!key) return new Array<number>(this.config.dimensions).fill(0);

    // Cache check
    if (this.config.cacheEnabled) {
      const cached = await this.cache.get(key);
      if (cached) {
        this._stats.cacheHits++;
        return cached;
      }
    }

    // Compute
    const start = Date.now();
    const embedding = await this.loader.embed(key);
    this._stats.totalComputeMs += Date.now() - start;
    this._stats.totalEmbedded++;
    this._stats.cacheMisses++;

    // Persist
    if (this.config.cacheEnabled) {
      await this.cache.set(key, embedding);
    }

    return embedding;
  }

  // ============================================================================
  // Batch: multiple texts
  // ============================================================================

  /**
   * Embed multiple texts.
   * Cache hits are returned immediately; uncached texts are computed together.
   */
  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    const results = new Array<number[]>(texts.length);
    const uncached: Array<{ index: number; text: string }> = [];

    // Check cache for each
    for (let i = 0; i < texts.length; i++) {
      const text = texts[i].trim();
      if (this.config.cacheEnabled) {
        const cached = await this.cache.get(text);
        if (cached) {
          results[i] = cached;
          this._stats.cacheHits++;
          continue;
        }
      }
      uncached.push({ index: i, text });
    }

    // Compute all uncached in one batch call
    if (uncached.length > 0) {
      const start = Date.now();
      const embeddings = await this.loader.embedBatch(uncached.map(u => u.text));
      this._stats.totalComputeMs += Date.now() - start;

      for (let j = 0; j < uncached.length; j++) {
        const { index, text } = uncached[j];
        const embedding = embeddings[j];
        results[index] = embedding;
        this._stats.totalEmbedded++;
        this._stats.cacheMisses++;

        if (this.config.cacheEnabled) {
          await this.cache.set(text, embedding);
        }
      }
    }

    return results;
  }

  // ============================================================================
  // Document: auto-chunk long text
  // ============================================================================

  /**
   * Embed a long document by:
   *   1. Chunking into ≤512-token pieces
   *   2. Embedding each chunk
   *   3. Averaging + re-normalizing all chunk vectors
   *
   * Short documents (fits in one chunk) take the fast path through embed().
   */
  async embedDocument(
    text: string,
    chunkOptions?: Partial<ChunkOptions>,
  ): Promise<number[]> {
    const chunks = this.chunker.chunk(text, chunkOptions);
    if (chunks.length === 0) return new Array<number>(this.config.dimensions).fill(0);
    if (chunks.length === 1) return this.embed(chunks[0]);

    const embeddings = await this.embedBatch(chunks);
    return averageEmbeddings(embeddings);
  }

  // ============================================================================
  // Similarity
  // ============================================================================

  /**
   * Semantic similarity between two texts.
   * Range: -1 (opposite) to 1 (identical).
   * Typical thresholds:
   *   > 0.7  very similar / same topic
   *   < 0.3  unrelated
   */
  async similarity(text1: string, text2: string): Promise<number> {
    const [e1, e2] = await Promise.all([this.embed(text1), this.embed(text2)]);
    return cosineSimilarity(e1, e2);
  }

  // ============================================================================
  // Full result object
  // ============================================================================

  /**
   * Like embed() but returns the full EmbeddingResult with metadata.
   */
  async embedFull(text: string): Promise<EmbeddingResult> {
    const embedding = await this.embed(text);
    return {
      text,
      embedding,
      dimensions: embedding.length,
      model: this.config.model,
      computedAt: new Date(),
    };
  }

  // ============================================================================
  // Warm-up
  // ============================================================================

  /**
   * Pre-load the model so the first real embed() call isn't slow.
   * Call this at server start-up.
   */
  async warmup(): Promise<void> {
    await this.loader.load();
  }

  // ============================================================================
  // Stats
  // ============================================================================

  getStats(): EmbeddingStats {
    const total = this._stats.totalEmbedded;
    return {
      totalEmbedded: total,
      cacheHits: this._stats.cacheHits,
      cacheMisses: this._stats.cacheMisses,
      avgComputeMs: total > 0 ? this._stats.totalComputeMs / total : 0,
      modelLoaded: this.loader.isLoaded(),
      model: this.config.model,
    };
  }

  getCacheStats() {
    return this.cache.getStats();
  }

  getConfig(): EmbeddingServiceConfig {
    return { ...this.config };
  }
}

// ============================================================================
// Factory
// ============================================================================

export interface EmbeddingServiceOptions {
  config?: Partial<EmbeddingServiceConfig>;
  /** Provide a custom loader (e.g., for testing with a mock) */
  loader?: TransformersLoader;
  /** Provide a custom cache instance */
  cache?: PersistentCache;
  /** Provide a custom chunker */
  chunker?: TextChunker;
  /** Use the global singleton loader (default: true) */
  useGlobalLoader?: boolean;
}

/**
 * Create a fully-wired EmbeddingService.
 *
 * @example
 * const service = createEmbeddingService()
 * await service.warmup()
 * const vec = await service.embed('hello world')
 */
export function createEmbeddingService(options: EmbeddingServiceOptions = {}): EmbeddingService {
  const config: EmbeddingServiceConfig = {
    ...DEFAULT_EMBEDDING_CONFIG,
    ...options.config,
  };

  const loader =
    options.loader ??
    (options.useGlobalLoader === false
      ? createTransformersLoader(config.model)
      : getGlobalLoader(config.model));

  const cache = options.cache ?? createPersistentCache(config.cachePath);
  const chunker = options.chunker ?? createTextChunker();

  return new EmbeddingService(loader, cache, chunker, config);
}

// ============================================================================
// Singleton for use across Buddy (Phase 6 imports this)
// ============================================================================

let _globalService: EmbeddingService | null = null;

export function getEmbeddingService(options?: EmbeddingServiceOptions): EmbeddingService {
  if (!_globalService) {
    _globalService = createEmbeddingService(options);
  }
  return _globalService;
}
