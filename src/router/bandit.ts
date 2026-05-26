/**
 * Buddy Router — Multi-Armed Bandit
 *
 * UCB1 (Upper Confidence Bound) algorithm for learning which agent
 * performs best for which task type. Persists stats across restarts.
 *
 * UCB1 score = (successes / total) + C * sqrt(ln(globalTotal) / agentTotal)
 *
 * The exploration constant C balances exploration vs exploitation.
 * Higher C = more exploration. Default C = sqrt(2) ≈ 1.414.
 *
 * Inspired by Ruflo's q-learning-router + agentdb Thompson Sampling.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AgentType, TaskType, AgentTaskStats, BanditState } from './types.js';
import { getBuddyDir } from '../utils/workspace-root.js';

// ============================================================================
// Constants
// ============================================================================

const getStoreDir = () => getBuddyDir('router');
const STORE_FILE  = 'bandit-stats.json';

/** UCB1 exploration constant. sqrt(2) is the standard default. */
const EXPLORATION_C = Math.SQRT2;

/** Minimum trials before trusting stats (prevents overfit on 1-2 samples). */
const MIN_TRIALS_FOR_CONFIDENCE = 3;

// ============================================================================
// Storage
// ============================================================================

function storeDir():  string { return resolve(getStoreDir()); }
function storePath(): string { return join(storeDir(), STORE_FILE); }

function ensureDir(): void {
  if (!existsSync(storeDir())) mkdirSync(storeDir(), { recursive: true });
}

function emptyState(): BanditState {
  return { stats: {}, totalDecisions: 0, version: '1.0.0' };
}

function loadState(): BanditState {
  try {
    if (existsSync(storePath())) {
      return JSON.parse(readFileSync(storePath(), 'utf-8')) as BanditState;
    }
  } catch { /* fall through */ }
  return emptyState();
}

function saveState(state: BanditState): void {
  ensureDir();
  writeFileSync(storePath(), JSON.stringify(state, null, 2), 'utf-8');
}

// ============================================================================
// Key helpers
// ============================================================================

function key(agent: AgentType, taskType: TaskType): string {
  return `${agent}::${taskType}`;
}

function emptyStats(): AgentTaskStats {
  return {
    successes: 0,
    failures: 0,
    totalDurationMs: 0,
    total: 0,
    lastUpdated: new Date().toISOString(),
  };
}

// ============================================================================
// RouterBandit
// ============================================================================

export class RouterBandit {
  private state: BanditState;

  constructor() {
    this.state = loadState();
  }

  // --------------------------------------------------------------------------
  // Core UCB1 selection
  // --------------------------------------------------------------------------

  /**
   * Select the best agent from candidates for the given task type.
   *
   * Uses UCB1:
   *   score = exploitationTerm + explorationTerm
   *   exploitation = successRate (successes / total)
   *   exploration  = C * sqrt(ln(globalTotal + 1) / (agentTotal + 1))
   *
   * Agents with zero history get a high score (optimistic initialisation)
   * to ensure they are tried at least once.
   */
  selectBestAgent(taskType: TaskType, candidates: AgentType[]): AgentType {
    if (candidates.length === 0) throw new Error('candidates must not be empty');
    if (candidates.length === 1) return candidates[0];

    const globalTotal = this.state.totalDecisions + 1;

    let bestAgent = candidates[0];
    let bestScore = -Infinity;

    for (const agent of candidates) {
      const stats = this.state.stats[key(agent, taskType)];

      if (!stats || stats.total === 0) {
        // Never tried → optimistic initial value (always try new options)
        bestAgent = agent;
        bestScore = Infinity;
        break;
      }

      const successRate   = stats.successes / stats.total;
      const exploration   = EXPLORATION_C * Math.sqrt(Math.log(globalTotal) / stats.total);
      const score         = successRate + exploration;

      if (score > bestScore) {
        bestScore = score;
        bestAgent = agent;
      }
    }

    return bestAgent;
  }

  // --------------------------------------------------------------------------
  // Outcome recording
  // --------------------------------------------------------------------------

  /**
   * Record the outcome of a completed task.
   * Called by the router once a task finishes.
   */
  recordOutcome(
    agentType: AgentType,
    taskType: TaskType,
    success: boolean,
    durationMs: number,
  ): void {
    const k = key(agentType, taskType);
    if (!this.state.stats[k]) this.state.stats[k] = emptyStats();

    const s = this.state.stats[k];
    if (success) s.successes++;
    else         s.failures++;
    s.totalDurationMs += Math.max(0, durationMs);
    s.total++;
    s.lastUpdated = new Date().toISOString();

    this.state.totalDecisions++;
    this.save();
  }

  // --------------------------------------------------------------------------
  // Confidence query
  // --------------------------------------------------------------------------

  /**
   * Get a confidence score (0–1) for an agent on a given task type.
   * Returns 0.5 when there's not enough history.
   */
  getConfidence(agentType: AgentType, taskType: TaskType): number {
    const stats = this.state.stats[key(agentType, taskType)];
    if (!stats || stats.total < MIN_TRIALS_FOR_CONFIDENCE) return 0.5;
    return stats.successes / stats.total;
  }

  /**
   * Average task duration in ms for an agent+task combination.
   * Returns undefined when there's no history.
   */
  getAvgDuration(agentType: AgentType, taskType: TaskType): number | undefined {
    const stats = this.state.stats[key(agentType, taskType)];
    if (!stats || stats.total === 0) return undefined;
    return stats.totalDurationMs / stats.total;
  }

  // --------------------------------------------------------------------------
  // Stats
  // --------------------------------------------------------------------------

  /**
   * Return all stats for inspection / reporting.
   */
  getStats(): BanditState {
    return structuredClone(this.state);
  }

  /**
   * Return the top agents ranked by overall success rate across all task types.
   */
  getTopAgents(limit = 5): Array<{ agent: AgentType; successRate: number; total: number }> {
    const totals = new Map<AgentType, { successes: number; total: number }>();

    for (const [k, stats] of Object.entries(this.state.stats)) {
      const agent = k.split('::')[0] as AgentType;
      if (!totals.has(agent)) totals.set(agent, { successes: 0, total: 0 });
      const t = totals.get(agent)!;
      t.successes += stats.successes;
      t.total     += stats.total;
    }

    return [...totals.entries()]
      .map(([agent, t]) => ({
        agent,
        successRate: t.total > 0 ? t.successes / t.total : 0,
        total: t.total,
      }))
      .sort((a, b) => b.successRate - a.successRate)
      .slice(0, limit);
  }

  // --------------------------------------------------------------------------
  // Persistence
  // --------------------------------------------------------------------------

  save(): void {
    saveState(this.state);
  }

  reload(): void {
    this.state = loadState();
  }

  reset(): void {
    this.state = emptyState();
    this.save();
  }
}

export function createRouterBandit(): RouterBandit {
  return new RouterBandit();
}
