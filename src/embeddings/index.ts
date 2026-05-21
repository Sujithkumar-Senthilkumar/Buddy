/**
 * Buddy Embeddings — Public API
 *
 * Phase 7: Embedding service backed by @huggingface/transformers (ONNX, local).
 *
 * Primary exports for Phase 6 (Memory) and beyond:
 *   getEmbeddingService()  — singleton EmbeddingService
 *   createEmbeddingService() — new instance with custom config
 */

export { EmbeddingService, createEmbeddingService, getEmbeddingService } from './embedding-service.js';
export { TransformersLoader, createTransformersLoader, getGlobalLoader } from './transformers-loader.js';
export { PersistentCache, createPersistentCache } from './persistent-cache.js';
export { TextChunker, createTextChunker } from './chunking.js';
export {
  normalize,
  cosineSimilarity,
  dotProduct,
  euclideanDistance,
  averageEmbeddings,
  findMostSimilar,
} from './normalization.js';
export type {
  EmbeddingResult,
  EmbeddingServiceConfig,
  EmbeddingStats,
  CacheStats,
  ChunkOptions,
  ChunkStrategy,
} from './types.js';
export { DEFAULT_EMBEDDING_CONFIG } from './types.js';
