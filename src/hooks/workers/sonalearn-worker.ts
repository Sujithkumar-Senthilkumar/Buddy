/**
 * Buddy Workers — SONA Learn Worker (Phase 9)
 *
 * Type: 'sona-learn'
 * Trigger: task_complete:any — runs after every task completes
 *          Also available as scheduled (hourly)
 *
 * Runs one SONA learning cycle:
 *   1. Find all open (incomplete) trajectories in the tracker
 *   2. Force a learning pass on them (extract patterns)
 *   3. Persist updated SONA state to disk
 *
 * This is the background job that ensures SONA doesn't need a manual
 * "force-learn" call — it learns continuously after every task.
 */

import type { IWorker, WorkerContext, WorkerResult } from '../types.js';

// ============================================================================
// Worker
// ============================================================================

export class SonaLearnWorker implements IWorker {
  readonly type = 'sona-learn' as const;

  async run(context: WorkerContext): Promise<WorkerResult> {
    const start = Date.now();

    try {
      const { getSonaManager } = await import('../../intelligence/index.js');
      const sona = getSonaManager();

      // Force a learning cycle — processes any pending trajectories
      const stats = await sona.forceLearn();

      return {
        type: 'sona-learn',
        success: true,
        summary:
          `SONA learning cycle complete: ${stats.newPatterns} pattern(s) learned, ` +
          `${stats.processed} trajectories processed`,
        output: stats,
        itemCount: stats.newPatterns,
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    } catch (err) {
      // SONA unavailable is non-fatal — might not be initialised yet
      return {
        type: 'sona-learn',
        success: false,
        summary: 'SONA learn worker skipped (manager unavailable)',
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

export function createSonaLearnWorker(): SonaLearnWorker {
  return new SonaLearnWorker();
}
