/**
 * Buddy Memory System — Shared Types
 *
 * All types used across Phase 6: Memory, MemoryQuery,
 * MemorySearchResult, MemoryBackend interface, stats.
 */

// ============================================================================
// Core Memory Types
// ============================================================================

/**
 * Namespaces — mirrors Ruflo's memory namespaces adapted for VS Code context.
 *
 * Ruflo uses: patterns, tasks, solutions, feedback, security, claude-memories
 * Buddy uses: same set, replacing claude-memories with workspace-context
 */
export type MemoryNamespace =
  | 'patterns'          // code/design patterns that worked
  | 'tasks'             // task context and decisions
  | 'solutions'         // bug fixes and resolutions
  | 'feedback'          // user corrections and preferences
  | 'security'          // vulnerability and security patterns
  | 'workspace-context' // imported VS Code / git workspace context (replaces claude-memories)
  | 'default';          // catch-all

/**
 * Memory tiers — inspired by Ruflo's agentdb hierarchical tiers.
 * working   = short-lived, current task context
 * episodic  = recent completed tasks
 * semantic  = long-term persistent knowledge
 */
export type MemoryTier = 'working' | 'episodic' | 'semantic';

export type MemoryType =
  | 'fact'
  | 'decision'
  | 'code'
  | 'error'
  | 'pattern'
  | 'result'
  | 'context';

// ============================================================================
// Memory Record
// ============================================================================

export interface Memory {
  /** Unique identifier (UUID) */
  id: string;
  /** The actual memory text content */
  content: string;
  type: MemoryType;
  /** Which agent created this memory */
  agentId?: string;
  /** Logical grouping (e.g. 'login-feature', 'auth-refactor') */
  namespace?: string;
  /** Hierarchical tier */
  tier?: MemoryTier;
  /** 384-dim vector from Phase 7 EmbeddingService */
  embedding?: number[];
  /** When this memory was created */
  timestamp: Date;
  /** Optional hard expiry */
  expiresAt?: Date;
  /** How many times this memory has been retrieved */
  accessCount?: number;
  /** Last time this memory was read */
  lastAccessedAt?: Date;
  /** Arbitrary structured metadata */
  metadata?: Record<string, unknown>;
}

// ============================================================================
// Query Types
// ============================================================================

export interface MemoryQuery {
  agentId?: string;
  namespace?: string;
  type?: MemoryType;
  tier?: MemoryTier;
  timeRange?: { start: Date; end: Date };
  /** Max results to return. Default: 20 */
  limit?: number;
  /** Offset for pagination */
  offset?: number;
  metadata?: Record<string, unknown>;
}

export interface MemorySearchResult extends Memory {
  /** Cosine similarity score: 0 (unrelated) → 1 (identical) */
  similarity: number;
}

// ============================================================================
// Backend Interface
// ============================================================================

export interface MemoryBackend {
  initialize(): Promise<void>;
  close(): Promise<void>;
  store(memory: Memory): Promise<Memory>;
  retrieve(id: string): Promise<Memory | undefined>;
  update(memory: Memory): Promise<void>;
  delete(id: string): Promise<void>;
  query(query: MemoryQuery): Promise<Memory[]>;
  vectorSearch(embedding: number[], k: number, filter?: MemoryQuery): Promise<MemorySearchResult[]>;
  clearAgent(agentId: string): Promise<void>;
}

// ============================================================================
// Hybrid Search Options
// ============================================================================

export interface HybridSearchOptions {
  /** Max results. Default: 10 */
  k?: number;
  /** Rerank candidates multiplier (fetch k * candidateMultiplier, then filter). Default: 2 */
  candidateMultiplier?: number;
  /** Minimum similarity threshold (0–1). Default: 0 */
  minSimilarity?: number;
  /** Filter by SQL-style MemoryQuery fields */
  filter?: MemoryQuery;
}

// ============================================================================
// Stats
// ============================================================================

export interface MemoryStats {
  totalMemories: number;
  byNamespace: Record<string, number>;
  byType: Record<string, number>;
  byTier: Record<string, number>;
  oldestMemory?: Date;
  newestMemory?: Date;
  vectorizedCount: number;
}
