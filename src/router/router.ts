/**
 * Buddy Router — Main Router
 *
 * Wires PatternMatcher + RouterBandit + TaskTracker + TaskQueue
 * into a single routeTask() entry point.
 *
 * Decision flow:
 *   1. Check explicit forceAgent/forceType overrides (escape hatch)
 *   2. Run swarm pattern check (regex multi-agent heuristics)
 *   3. Run keyword pattern matching → ranked candidate agents
 *   4. Run bandit UCB1 selection on top candidates
 *   5. Compute confidence from pattern strength + bandit history
 *   6. Return RouteResult
 */

import { EventEmitter } from 'events';
import {
  PatternMatcher,
  createPatternMatcher,
  computeComplexity,
} from './pattern-matcher.js';
import { RouterBandit, createRouterBandit } from './bandit.js';
import { TaskTracker, createTaskTracker } from './task-tracker.js';
import { TaskQueue, createTaskQueue } from './task-queue.js';
import type {
  AgentType,
  TaskType,
  SwarmTopology,
  RouteResult,
  RouteOptions,
  RouterStats,
  Task,
} from './types.js';

// ============================================================================
// Router Stats (in-process only — resets on restart)
// ============================================================================

interface LiveStats {
  totalRouted: number;
  swarmRouted: number;
  singleRouted: number;
  sumConfidence: number;
  agentCounts: Map<AgentType, number>;
}

// ============================================================================
// Router
// ============================================================================

export class Router extends EventEmitter {
  private readonly matcher: PatternMatcher;
  private readonly bandit:  RouterBandit;
  readonly tracker: TaskTracker;
  readonly queue:   TaskQueue;

  private stats: LiveStats = {
    totalRouted:   0,
    swarmRouted:   0,
    singleRouted:  0,
    sumConfidence: 0,
    agentCounts:   new Map(),
  };

  constructor(
    matcher: PatternMatcher = createPatternMatcher(),
    bandit:  RouterBandit   = createRouterBandit(),
    tracker: TaskTracker    = createTaskTracker(),
    queue:   TaskQueue      = createTaskQueue(),
  ) {
    super();
    this.matcher = matcher;
    this.bandit  = bandit;
    this.tracker = tracker;
    this.queue   = queue;
  }

  // --------------------------------------------------------------------------
  // Main entry point
  // --------------------------------------------------------------------------

  /**
   * Route a task description to the best agent(s).
   *
   * Returns a RouteResult without mutating any task state.
   * Use routeTask() to also create + update a Task record.
   */
  route(description: string, options: RouteOptions = {}): RouteResult {
    // 1. Force overrides
    if (options.forceAgent) {
      const result: RouteResult = {
        agents:     [options.forceAgent],
        useSwarm:   false,
        confidence: 1.0,
        reason:     `forced agent: ${options.forceAgent}`,
        taskType:   options.forceType ?? this.matcher.inferTaskType(description),
      };
      this.recordStats(result);
      return result;
    }

    // 2. Infer task type
    const taskType = options.forceType ?? this.matcher.inferTaskType(description);

    // 3. Check swarm patterns first (explicit multi-agent regex)
    const swarmMatch = this.matcher.matchSwarmPattern(description);
    if (swarmMatch) {
      // Refine agent order using bandit confidence within the swarm set
      const refined = this.refineWithBandit(swarmMatch.agents, taskType);
      const confidence = this.computeSwarmConfidence(refined, taskType, description);

      const result: RouteResult = {
        agents:    refined,
        useSwarm:  true,
        topology:  swarmMatch.topology,
        confidence,
        reason:    swarmMatch.reason,
        taskType,
      };
      this.recordStats(result);
      return result;
    }

    // 4. Keyword pattern matching → ranked candidates
    const candidateAgents = this.matcher.matchAgents(description);

    // 5. Bandit picks the best single agent from top candidates
    //    We pass up to 3 candidates so bandit can explore alternatives
    const topCandidates = candidateAgents.slice(0, 3);
    const bestAgent     = this.bandit.selectBestAgent(taskType, topCandidates);

    // 6. Decide if we still need a swarm (multi-agent from keyword hits)
    //    Heuristic: if ≥2 distinct agents scored and moderate complexity → swarm.
    //    Threshold lowered to 0.50 because the swarm regex above (Phase 3 workaround)
    //    intentionally misses some synonym variants. Phase 7 semantic embeddings
    //    will replace this whole block with vector-similarity swarm detection.
    const complexity = computeComplexity(description);
    const useSwarm   = candidateAgents.length >= 2 && complexity >= 0.50;
    const agents     = useSwarm ? this.selectSwarmAgents(candidateAgents, taskType) : [bestAgent];
    const topology   = useSwarm ? this.matcher.suggestTopology(agents.length) : undefined;

    // 7. Confidence = bandit confidence blended with pattern coverage
    const patternScore  = Math.min(1, candidateAgents.length * 0.15 + 0.4);
    const banditScore   = this.bandit.getConfidence(bestAgent, taskType);
    const confidence    = (patternScore + banditScore) / 2;

    const result: RouteResult = {
      agents,
      useSwarm,
      topology,
      confidence: Math.max(0.1, Math.min(1.0, confidence)),
      reason:     this.buildReason(agents, taskType, candidateAgents),
      taskType,
    };

    const minConf = options.minConfidence ?? 0;
    if (result.confidence < minConf) {
      result.agents     = ['coder'];
      result.useSwarm   = false;
      result.topology   = undefined;
      result.reason     = `low confidence (${result.confidence.toFixed(2)}) — fell back to coder`;
    }

    this.recordStats(result);
    return result;
  }

  // --------------------------------------------------------------------------
  // Task-lifecycle helpers
  // --------------------------------------------------------------------------

  /**
   * Route a description AND create a Task record + enqueue it.
   * Returns the created Task with routeResult populated.
   */
  routeAndEnqueue(
    description: string,
    taskOptions: { type?: TaskType; priority?: Task['priority']; metadata?: Record<string, unknown> } = {},
    routeOptions: RouteOptions = {},
  ): Task {
    const routeResult = this.route(description, routeOptions);

    const task = this.tracker.create(description, {
      type:     taskOptions.type     ?? routeResult.taskType,
      priority: taskOptions.priority ?? 'medium',
      metadata: taskOptions.metadata,
    });

    this.tracker.markRouting(task.id);
    this.tracker.markAssigned(task.id, routeResult, routeResult.agents);

    this.queue.enqueue(task);

    this.emit('task:queued', { task, routeResult });
    return this.tracker.get(task.id)!;
  }

  /**
   * Record a completed outcome back into the bandit for learning.
   * Call this when an agent finishes a task.
   */
  recordOutcome(
    taskId: string,
    agentType: AgentType,
    success: boolean,
    durationMs: number,
  ): void {
    const task = this.tracker.get(taskId);
    if (!task) return;

    this.bandit.recordOutcome(agentType, task.type, success, durationMs);

    if (success) {
      this.tracker.complete(taskId, undefined);
      this.queue.complete(taskId);
    } else {
      this.tracker.fail(taskId, 'agent reported failure');
      this.queue.complete(taskId);
    }

    this.emit('task:outcome', { taskId, agentType, success });
  }

  // --------------------------------------------------------------------------
  // Stats
  // --------------------------------------------------------------------------

  getStats(): RouterStats {
    const topAgents = [...this.stats.agentCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([agent, count]) => ({ agent, count }));

    return {
      totalRouted:      this.stats.totalRouted,
      swarmRouted:      this.stats.swarmRouted,
      singleAgentRouted: this.stats.singleRouted,
      avgConfidence:
        this.stats.totalRouted > 0
          ? this.stats.sumConfidence / this.stats.totalRouted
          : 0,
      topAgents,
    };
  }

  getBanditStats() {
    return this.bandit.getStats();
  }

  // --------------------------------------------------------------------------
  // Private helpers
  // --------------------------------------------------------------------------

  /**
   * Re-order a swarm agent list using bandit confidence so the most-proven
   * agent appears first (acts as coordinator/queen in hierarchical topology).
   */
  private refineWithBandit(agents: AgentType[], taskType: TaskType): AgentType[] {
    return [...agents].sort(
      (a, b) => this.bandit.getConfidence(b, taskType) - this.bandit.getConfidence(a, taskType)
    );
  }

  /**
   * Select agents for an implicit swarm (from keyword match overflow).
   * Take the top 2–3 agents; always include bandit-selected best.
   */
  private selectSwarmAgents(candidates: AgentType[], taskType: TaskType): AgentType[] {
    const limit = Math.min(3, candidates.length);
    const top   = candidates.slice(0, limit);
    return this.refineWithBandit(top, taskType);
  }

  private computeSwarmConfidence(agents: AgentType[], taskType: TaskType, _description: string): number {
    if (agents.length === 0) return 0.5;
    const avg = agents.reduce(
      (sum, a) => sum + this.bandit.getConfidence(a, taskType), 0
    ) / agents.length;
    // Swarm patterns are explicit regex matches → base confidence boost
    return Math.min(1.0, avg + 0.15);
  }

  private buildReason(agents: AgentType[], taskType: TaskType, allMatches: AgentType[]): string {
    const primary = agents[0];
    if (agents.length === 1) {
      return `${primary} selected for ${taskType} task (keyword match: ${allMatches.slice(0, 3).join(', ')})`;
    }
    return `swarm [${agents.join(', ')}] for ${taskType} task (${allMatches.length} agent types matched)`;
  }

  private recordStats(result: RouteResult): void {
    this.stats.totalRouted++;
    this.stats.sumConfidence += result.confidence;
    if (result.useSwarm) this.stats.swarmRouted++;
    else                 this.stats.singleRouted++;

    for (const agent of result.agents) {
      this.stats.agentCounts.set(agent, (this.stats.agentCounts.get(agent) ?? 0) + 1);
    }
  }
}

// ============================================================================
// Factory
// ============================================================================

/** Singleton instance — shared across the MCP server process. */
let _router: Router | undefined;

export function getRouter(): Router {
  if (!_router) _router = createRouter();
  return _router;
}

export function createRouter(
  matcher?: PatternMatcher,
  bandit?:  RouterBandit,
  tracker?: TaskTracker,
  queue?:   TaskQueue,
): Router {
  return new Router(matcher, bandit, tracker, queue);
}
