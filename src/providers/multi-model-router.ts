/**
 * Buddy Providers — Multi-Model Router (Phase 11)
 *
 * Routes each task type to the optimal model via a routing table.
 * Called by ProviderManager.complete() to produce a per-request modelOverride.
 * The provider config's default model is NEVER mutated.
 *
 * Routing table rationale:
 *   claude-sonnet-4-6 → code/review/security/research
 *     Claude Sonnet 4.6 outperforms GPT-4o on reasoning-heavy coding tasks
 *     (SWE-bench, HumanEval). Since it's included in Copilot subscription
 *     at no extra cost, use the best available model for hard tasks.
 *
 *   claude-haiku-4-5  → test/docs/general
 *     Haiku 4.5 is extremely fast — ideal for high-volume, simpler tasks.
 *
 * Adaptive behaviour:
 *   updateRoute() tracks per-(taskType, model) success/failure stats.
 *   If a model's failure rate exceeds 50% for a task type, the router
 *   falls back to claude-haiku-4-5 for that type (fast + reliable).
 *   SONA (Phase 8) feeds broader learning; this router handles LLM-level
 *   routing only.
 *
 * Used by:
 *   src/providers/provider-manager.ts
 */

import type { TaskType } from './types.js';

// ============================================================================
// Stats tracking
// ============================================================================

interface RouteStats {
  successes: number;
  failures:  number;
  totalLatencyMs: number;
  lastUsed:  number;
}

// ============================================================================
// MultiModelRouter
// ============================================================================

export class MultiModelRouter {
  /**
   * Routing table — maps TaskType to the preferred model.
   * Values here are model API identifiers (as returned by listModels()).
   *
   * IMPORTANT: Verify these IDs match your Copilot subscription by running:
   *   provider.listModels()
   * The UI display name (e.g. "Claude Sonnet 4.6") may differ from the API ID.
   */
  private readonly routingTable = new Map<TaskType, string>([
    ['code',     'claude-sonnet-4-6'],  // best reasoning for code generation
    ['test',     'claude-haiku-4-5'],   // fast + cheap for test writing
    ['review',   'claude-sonnet-4-6'],  // deep reasoning for code review
    ['docs',     'claude-haiku-4-5'],   // fast for documentation
    ['research', 'claude-sonnet-4-6'],  // broad knowledge + reasoning
    ['security', 'claude-sonnet-4-6'],  // best for security analysis
    ['general',  'claude-haiku-4-5'],   // default fast model
  ]);

  /** Per-(taskType:model) performance stats */
  private readonly stats = new Map<string, RouteStats>();

  // ── selectModel ──────────────────────────────────────────────────────────

  /**
   * Select the best model for a given task type.
   *
   * @param taskType   - The task type (from AGENT_TASK_TYPE_MAP or request)
   * @param providerDefault - The provider's configured default model
   *                          (used when taskType is undefined)
   * @returns Model API identifier string
   */
  selectModel(taskType: TaskType | undefined, providerDefault: string): string {
    if (!taskType) return providerDefault;
    return this.routingTable.get(taskType) ?? providerDefault;
  }

  // ── updateRoute ───────────────────────────────────────────────────────────

  /**
   * Record the outcome of a completion and adapt routing if needed.
   * Called by ProviderManager after every successful or failed completion.
   *
   * Adaptation rule: if failure rate for (taskType, model) exceeds 50%
   * (minimum 4 samples), fall back to claude-haiku-4-5 for that task type.
   */
  updateRoute(
    taskType: TaskType,
    model: string,
    success: boolean,
    latencyMs: number,
  ): void {
    const key  = `${taskType}:${model}`;
    const stat = this.stats.get(key) ?? {
      successes: 0, failures: 0, totalLatencyMs: 0, lastUsed: 0,
    };

    if (success) {
      stat.successes++;
      stat.totalLatencyMs += latencyMs;
    } else {
      stat.failures++;
    }
    stat.lastUsed = Date.now();
    this.stats.set(key, stat);

    // Adapt: require at least 4 samples before penalising
    const total = stat.successes + stat.failures;
    if (total >= 4 && stat.failures / total > 0.5) {
      this.routingTable.set(taskType, 'claude-haiku-4-5');
    }
  }

  // ── overrideRoute ─────────────────────────────────────────────────────────

  /** Manually set the model for a task type (e.g. from config or tests) */
  overrideRoute(taskType: TaskType, model: string): void {
    this.routingTable.set(taskType, model);
  }

  // ── getters ───────────────────────────────────────────────────────────────

  /** Snapshot of the current routing table */
  getRoutingTable(): Record<string, string> {
    return Object.fromEntries(this.routingTable);
  }

  /** Per-(taskType, model) stats snapshot */
  getStats(): Record<string, RouteStats> {
    return Object.fromEntries(this.stats);
  }

  /** Average latency for (taskType, model) in ms, or 0 if no data */
  getAvgLatency(taskType: TaskType, model: string): number {
    const stat = this.stats.get(`${taskType}:${model}`);
    if (!stat || stat.successes === 0) return 0;
    return Math.round(stat.totalLatencyMs / stat.successes);
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createMultiModelRouter(): MultiModelRouter {
  return new MultiModelRouter();
}
