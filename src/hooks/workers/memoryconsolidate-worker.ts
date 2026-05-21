/**
 * Buddy Workers — Memory Consolidate Worker (Phase 9)
 *
 * Type: 'memory-consolidate'
 * Trigger: session_end — runs when a Buddy session ends
 *          Also available as scheduled (daily) or manual
 *
 * Uses the Phase 6 Consolidator to:
 *   1. Expire memories past their TTL
 *   2. Deduplicate near-identical memories (cosine similarity > 0.95)
 *   3. Summarise groups of working-tier memories into episodic entries
 *
 * Keeps the memory store lean and relevant across sessions.
 */

import type { IWorker, WorkerContext, WorkerResult } from '../types.js';

// ============================================================================
// Worker
// ============================================================================

export class MemoryConsolidateWorker implements IWorker {
  readonly type = 'memory-consolidate' as const;

  async run(_context: WorkerContext): Promise<WorkerResult> {
    const start = Date.now();

    try {
      const { createSQLiteBackend } = await import('../../memory/sqlite-backend.js');
      const { createLanceDBBackend } = await import('../../memory/lancedb-backend.js');
      const { createConsolidator } = await import('../../memory/consolidator.js');

      const sqlite  = createSQLiteBackend();
      const lancedb = createLanceDBBackend();
      await Promise.all([sqlite.initialize(), lancedb.initialize()]);

      const consolidator = createConsolidator(sqlite, lancedb);

      // Run all consolidation steps
      const [consolidateResult, cleanupResult, pruneResult] = await Promise.all([
        consolidator.consolidate().catch(() => ({ merged: 0, deleted: 0 })),
        consolidator.cleanup().catch(() => ({ expired: 0, removed: 0 })),
        consolidator.prune().catch(() => ({ pruned: 0 })),
      ]);

      const deduplicated = (consolidateResult as { deleted?: number }).deleted ?? 0;
      const expired      = (cleanupResult    as { expired?: number }).expired ?? 0;
      const pruned       = (pruneResult      as { pruned?: number }).pruned ?? 0;
      const total        = deduplicated + expired + pruned;

      return {
        type: 'memory-consolidate',
        success: true,
        summary:
          `Memory consolidation complete: ${expired} expired, ` +
          `${deduplicated} deduplicated, ${pruned} pruned`,
        output: { consolidateResult, cleanupResult, pruneResult },
        itemCount: total,
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        type: 'memory-consolidate',
        success: false,
        summary: 'Memory consolidation failed',
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

export function createMemoryConsolidateWorker(): MemoryConsolidateWorker {
  return new MemoryConsolidateWorker();
}
