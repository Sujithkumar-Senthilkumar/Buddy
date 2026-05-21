/**
 * Buddy Memory — HNSW Index Manager
 *
 * Manages LanceDB's vector index lifecycle.
 * LanceDB uses IVF-PQ internally (similar to HNSW) for ANN search.
 *
 * Behaviour:
 *   - Below INDEX_THRESHOLD rows → brute-force scan (LanceDB default, accurate)
 *   - At/above INDEX_THRESHOLD rows → build IVF-PQ index (150x+ faster)
 *   - After bulk deletes → compact the table to reclaim space
 *
 * This mirrors Ruflo's 150x-12,500x speed improvement claim from agentdb's HNSW.
 * LanceDB's IVF-PQ achieves similar gains at scale.
 */

import * as lancedb from '@lancedb/lancedb';

// ============================================================================
// Constants
// ============================================================================

/** Minimum rows before building an index (brute-force is fine below this) */
const INDEX_THRESHOLD = 1_000;

/** IVF partitions — rule of thumb: sqrt(N) for N vectors */
const IVF_PARTITIONS = 32;

/** PQ sub-vectors — must divide vector_dims (384 / 8 = 48) */
const PQ_SUB_VECTORS = 8;

// ============================================================================
// HnswIndex
// ============================================================================

export class HnswIndex {
  private indexBuilt = false;

  /**
   * Build or rebuild the IVF-PQ index on the LanceDB table.
   * Only builds if the table has at least INDEX_THRESHOLD rows.
   * Safe to call multiple times — subsequent calls are no-ops unless forced.
   */
  async buildIndex(table: lancedb.Table, force = false): Promise<boolean> {
    if (this.indexBuilt && !force) return false;

    const rowCount = await table.countRows();
    if (rowCount < INDEX_THRESHOLD) {
      // Not enough data — brute force is fine and more accurate
      return false;
    }

    try {
      await table.createIndex('vector', {
        config: lancedb.Index.ivfPq({
          numPartitions: IVF_PARTITIONS,
          numSubVectors: PQ_SUB_VECTORS,
        }),
      });
      this.indexBuilt = true;
      return true;
    } catch {
      // Index may already exist or table is locked — non-fatal
      return false;
    }
  }

  /**
   * Compact the LanceDB table to reclaim space after bulk deletes.
   * LanceDB uses append-only files; compaction rewrites the dataset.
   */
  async compact(table: lancedb.Table): Promise<void> {
    try {
      await table.optimize();
    } catch {
      // Optimize unavailable on this version — non-fatal
    }
  }

  /**
   * Check whether the table is large enough to benefit from indexing.
   */
  async needsIndex(table: lancedb.Table): Promise<boolean> {
    const count = await table.countRows();
    return count >= INDEX_THRESHOLD;
  }

  isBuilt(): boolean {
    return this.indexBuilt;
  }

  reset(): void {
    this.indexBuilt = false;
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createHnswIndex(): HnswIndex {
  return new HnswIndex();
}
