/**
 * Buddy Intelligence — SONA Manager (Phase 8)
 *
 * The main orchestrator. Wires together:
 *   TrajectoryTracker  — record agent actions step by step
 *   PatternLearner     — extract + retrieve patterns from HybridBackend
 *   MoERouter          — pick the best expert/model per task
 *   ReasoningBank      — store/retrieve reasoning chains
 *   PersistentSONAState — checkpoint state to disk
 *
 * Equivalent to Ruflo's 4-step pipeline:
 *   RETRIEVE     → getContext()         uses PatternLearner.findSimilar()
 *   JUDGE        → MoERouter.route()    picks the best expert
 *   DISTILL      → endTrajectory()      calls PatternLearner.learn()
 *   CONSOLIDATE  → forceLearn() / save  persists to .buddy/intelligence/
 *
 * Used by:
 *   src/tools/sona-tools.ts   — MCP sona/* tools (Phase 2 stubs → wired here)
 *   src/agents/agent-runner.ts — wraps every task with trajectory recording
 */

import { TrajectoryTracker, createTrajectoryTracker } from './trajectory-tracker.js';
import { PatternLearner,     createPatternLearner }    from './pattern-learner.js';
import { MoERouter,          createMoERouter }         from './moe-router.js';
import { ReasoningBank,      createReasoningBank }     from './reasoning-bank.js';
import {
  PersistentSONAState,
  createPersistentSONAState,
} from './persistent-sona.js';
import type {
  AgentType,
  Trajectory,
  TrajectoryStep,
  TrajectoryVerdict,
  PatternSearchResult,
  ReasoningChain,
  MoERoute,
  SONAStats,
  SONAState,
} from './types.js';

// ============================================================================
// SONAManager
// ============================================================================

export class SONAManager {
  private readonly tracker:    TrajectoryTracker;
  private readonly learner:    PatternLearner;
  private readonly moe:        MoERouter;
  private readonly reasoning:  ReasoningBank;
  private readonly persist:    PersistentSONAState;
  private readonly createdAt = Date.now();

  private enabled           = true;
  private learnCycles       = 0;
  private loraAdaptations   = 0;
  /** IDs of trajectories that have already been passed through learn() */
  private readonly learnedIds = new Set<string>();

  constructor(
    tracker?:   TrajectoryTracker,
    learner?:   PatternLearner,
    moe?:       MoERouter,
    reasoning?: ReasoningBank,
    persist?:   PersistentSONAState,
  ) {
    this.tracker   = tracker   ?? createTrajectoryTracker();
    this.learner   = learner   ?? createPatternLearner();
    this.moe       = moe       ?? createMoERouter();
    this.reasoning = reasoning ?? createReasoningBank();
    this.persist   = persist   ?? createPersistentSONAState();

    // Restore counters from disk
    const saved = this.persist.load();
    if (saved) {
      this.enabled         = saved.enabled;
      this.learnCycles     = saved.learnCycles;
      this.loraAdaptations = saved.loraAdaptations;
    }
  }

  // --------------------------------------------------------------------------
  // Trajectory lifecycle
  // --------------------------------------------------------------------------

  /**
   * Begin recording a trajectory for an agent.
   * Returns the trajectoryId.
   */
  beginTrajectory(
    agentId:   string,
    agentType: AgentType,
    context:   Record<string, unknown> = {},
  ): string {
    if (!this.enabled) return 'sona-disabled';
    return this.tracker.begin(agentId, agentType, context);
  }

  /**
   * Record a single action step.
   */
  recordStep(
    trajectoryId: string,
    action:       string,
    options: {
      observation?: string;
      reward?:      number;
      metadata?:    Record<string, unknown>;
    } = {},
  ): TrajectoryStep | null {
    if (!this.enabled || trajectoryId === 'sona-disabled') return null;
    try {
      return this.tracker.step(trajectoryId, action, options);
    } catch {
      return null;
    }
  }

  /**
   * End trajectory, trigger learning on success, persist to disk.
   */
  async endTrajectory(
    trajectoryId: string,
    verdict:      TrajectoryVerdict,
  ): Promise<Trajectory | null> {
    if (!this.enabled || trajectoryId === 'sona-disabled') return null;

    let traj: Trajectory;
    try {
      traj = this.tracker.end(trajectoryId, verdict);
    } catch {
      return null;
    }

    if (verdict === 'success') {
      await this.learnFromTrajectory(traj);
    }

    return traj;
  }

  /**
   * Add or merge context into an active trajectory.
   */
  addContext(trajectoryId: string, extra: Record<string, unknown>): void {
    if (!this.enabled || trajectoryId === 'sona-disabled') return;
    try {
      this.tracker.addContext(trajectoryId, extra);
    } catch { /* silently ignore on ended trajectories */ }
  }

  // --------------------------------------------------------------------------
  // RETRIEVE — getContext
  // --------------------------------------------------------------------------

  /**
   * Get relevant past patterns + reasoning chains for a task.
   * Inject the returned string into the agent's LLM prompt as context.
   *
   * Equivalent to Ruflo's RETRIEVE step.
   */
  async getContext(task: string, topK = 3): Promise<string> {
    if (!this.enabled) return '';

    const [patterns, chains] = await Promise.all([
      this.learner.findSimilar(task, topK, 0.5),
      this.reasoning.findSimilar(task, 2, 0.5),
    ]);

    if (patterns.length === 0 && chains.length === 0) return '';

    const lines: string[] = ['## Relevant past learnings\n'];

    if (patterns.length > 0) {
      lines.push('### Patterns from successful agents:');
      for (const { pattern, similarity } of patterns) {
        lines.push(
          `- [${pattern.agentType} | ${pattern.category} | sim:${similarity.toFixed(2)}] ${pattern.content}`,
        );
      }
    }

    if (chains.length > 0) {
      lines.push('\n### Reasoning chains:');
      for (const { chain, similarity } of chains) {
        lines.push(`- [sim:${similarity.toFixed(2)}] ${chain.problem}`);
        lines.push(`  Steps: ${chain.steps.join(' → ')}`);
        lines.push(`  Conclusion: ${chain.conclusion}`);
      }
    }

    return lines.join('\n');
  }

  // --------------------------------------------------------------------------
  // JUDGE — route
  // --------------------------------------------------------------------------

  /**
   * Get the best expert/model for a task.
   * Equivalent to Ruflo's JUDGE step (hooks_model-route).
   */
  route(task: string, preferredAgentType?: AgentType): MoERoute {
    return this.moe.route(task, preferredAgentType);
  }

  /**
   * Record outcome to train the MoE router bandit.
   */
  recordRouteOutcome(
    expertName: string,
    success:    boolean,
    latencyMs?: number,
  ): void {
    this.moe.recordOutcome(expertName, success, latencyMs);
  }

  // --------------------------------------------------------------------------
  // Pattern / Reasoning Bank public API
  // --------------------------------------------------------------------------

  async findPatterns(query: string, topK = 5): Promise<PatternSearchResult[]> {
    return this.learner.findSimilar(query, topK);
  }

  async storeReasoning(input: {
    problem:    string;
    steps:      string[];
    conclusion: string;
    confidence?: number;
  }): Promise<ReasoningChain> {
    return this.reasoning.store(input);
  }

  async findReasoning(
    problem: string,
    topK    = 3,
  ): Promise<Array<{ chain: ReasoningChain; similarity: number }>> {
    return this.reasoning.findSimilar(problem, topK);
  }

  // --------------------------------------------------------------------------
  // forceLearn — CONSOLIDATE step
  // --------------------------------------------------------------------------

  /**
   * Manually trigger a learning cycle over all completed-but-unlearned
   * trajectories. Equivalent to Ruflo's agentdb_consolidate.
   */
  async forceLearn(): Promise<{ processed: number; newPatterns: number }> {
    // Only process trajectories not yet passed through learn()
    const completed = this.tracker.completed().filter(
      t => t.verdict === 'success' && !this.learnedIds.has(t.id),
    );
    let processed   = 0;
    let newPatterns = 0;

    for (const traj of completed) {
      const patterns = await this.learner.learn(traj);
      if (patterns.length > 0) {
        this.learnedIds.add(traj.id);
        newPatterns += patterns.length;
      }
      processed++;
    }

    if (processed > 0) {
      this.learnCycles++;
      this.saveToDisk();
    }

    return { processed, newPatterns };
  }

  // --------------------------------------------------------------------------
  // LoRA adaptation (stub — real weights in Phase 11)
  // --------------------------------------------------------------------------

  /**
   * Apply a micro-adaptation to the MoE router weights for an agent type.
   * Full LoRA fine-tuning is Phase 11 territory. Here we adjust the
   * UCB1 bandit by recording a synthetic outcome.
   */
  applyMicroLora(
    agentType:      AgentType,
    adaptationType: 'boost-reward' | 'penalise-pattern' | 'reset-weights',
    strength        = 0.1,
  ): { adaptationId: string; applied: boolean } {
    const expert = this.moe.listExperts().find(e => e.agentType === agentType);
    if (!expert) return { adaptationId: 'none', applied: false };

    if (adaptationType === 'boost-reward') {
      // Simulate a synthetic success outcome with the given strength
      for (let i = 0; i < Math.round(strength * 10); i++) {
        this.moe.recordOutcome(expert.name, true);
      }
    } else if (adaptationType === 'penalise-pattern') {
      for (let i = 0; i < Math.round(strength * 10); i++) {
        this.moe.recordOutcome(expert.name, false);
      }
    }
    // 'reset-weights' is handled in Phase 11

    this.loraAdaptations++;
    this.saveToDisk();

    return {
      adaptationId: `lora-${Date.now().toString(36)}`,
      applied: true,
    };
  }

  // --------------------------------------------------------------------------
  // Enable / disable
  // --------------------------------------------------------------------------

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.saveToDisk();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  // --------------------------------------------------------------------------
  // Stats
  // --------------------------------------------------------------------------

  getStats(): SONAStats {
    const all      = this.tracker.list();
    const active   = all.filter(t => t.verdict === undefined);
    const completed = all.filter(t => t.verdict !== undefined);
    const patterns = this.moe.stats();

    const byAgentType: Partial<Record<AgentType, number>> = {};
    for (const traj of completed) {
      byAgentType[traj.agentType] = (byAgentType[traj.agentType] ?? 0) + 1;
    }

    const expertStats  = Object.values(patterns);
    const avgConfidence = expertStats.length
      ? expertStats.reduce((s, e) => s + e.successRate, 0) / expertStats.length
      : 0;

    return {
      enabled: this.enabled,
      trajectories: {
        total:     all.length,
        active:    active.length,
        completed: completed.length,
        abandoned: completed.filter(t => t.verdict === 'partial').length,
      },
      patterns: {
        total:       Object.keys(patterns).length,
        byAgentType,
        avgConfidence,
      },
      reasoningChains: { total: 0 },   // count would require a HybridBackend query
      learnCycles:      this.learnCycles,
      loraAdaptations:  this.loraAdaptations,
      uptime:           Date.now() - this.createdAt,
    };
  }

  // --------------------------------------------------------------------------
  // Accessors (used by sona-tools)
  // --------------------------------------------------------------------------

  getTrajectory(id: string): Trajectory | undefined {
    return this.tracker.get(id);
  }

  listTrajectories(filter?: {
    agentType?: AgentType;
    verdict?:   TrajectoryVerdict | 'active';
  }): Trajectory[] {
    return this.tracker.list(filter);
  }

  // --------------------------------------------------------------------------
  // Private
  // --------------------------------------------------------------------------

  private async learnFromTrajectory(traj: Trajectory): Promise<void> {
    if (this.learnedIds.has(traj.id)) return;  // already learned, skip
    const patterns = await this.learner.learn(traj);
    if (patterns.length > 0) {
      this.learnedIds.add(traj.id);
      this.learnCycles++;
      if (traj.metrics) traj.metrics.learningTriggered = true;
      this.saveToDisk();
    }
  }

  private saveToDisk(): void {
    try {
      const state: SONAState = {
        version:          '1.0.0',
        enabled:          this.enabled,
        learnCycles:      this.learnCycles,
        loraAdaptations:  this.loraAdaptations,
        patterns:         [],  // patterns live in HybridBackend; only counters here
        reasoningChains:  [],
        updatedAt:        new Date().toISOString(),
      };
      this.persist.save(state);
    } catch { /* non-fatal */ }
  }
}

// ============================================================================
// Singleton
// ============================================================================

let _instance: SONAManager | null = null;

export function getSonaManager(): SONAManager {
  if (!_instance) _instance = new SONAManager();
  return _instance;
}

export function resetSonaManager(): void {
  _instance = null;
}

// ============================================================================
// Factory
// ============================================================================

export function createSonaManager(
  tracker?:   TrajectoryTracker,
  learner?:   PatternLearner,
  moe?:       MoERouter,
  reasoning?: ReasoningBank,
  persist?:   PersistentSONAState,
): SONAManager {
  return new SONAManager(tracker, learner, moe, reasoning, persist);
}
