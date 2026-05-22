/**
 * Buddy Agent Manager — Main Entry Point
 *
 * Orchestrates the full agent lifecycle:
 *   spawn → assignTask → terminate
 *
 * Wires together:
 *   AgentPool     — process pool (reuse, max size, eviction)
 *   AgentLifecycle — state machine with history
 *   HybridBackend — Phase 6: read namespace context before task, store results after
 *
 * Used by:
 *   src/tools/agent-tools.ts  — MCP agent/* tools
 *   src/swarm/               — Phase 5 Swarm Coordinator
 */

import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { AgentPool, createAgentPool } from './agent-pool.js';
import { AgentLifecycle, createAgentLifecycle } from './agent-lifecycle.js';
import { getHybridBackend, generateMemoryId } from '../memory/index.js';
import { getDefaultRole } from './types/index.js';
import type {
  AgentType,
  AgentStatus,
  AgentState,
  AgentMetrics,
  AgentTaskPayload,
  AgentResultPayload,
  SpawnOptions,
} from './types.js';

// ============================================================================
// Types
// ============================================================================

export interface AgentManagerOptions {
  /** Maximum agents in the pool (default 20). */
  maxAgents?: number;
  /** External pool instance (for testing / dependency injection). */
  pool?: AgentPool;
  /** External lifecycle instance (for testing / dependency injection). */
  lifecycle?: AgentLifecycle;
}

// ============================================================================
// AgentManager
// ============================================================================

export class AgentManager extends EventEmitter {
  private readonly pool:      AgentPool;
  private readonly lifecycle: AgentLifecycle;

  /** In-memory state for all agents (id → AgentState). */
  private readonly states = new Map<string, AgentState>();

  constructor(options: AgentManagerOptions = {}) {
    super();
    this.pool      = options.pool      ?? createAgentPool(options.maxAgents ?? 20);
    this.lifecycle = options.lifecycle ?? createAgentLifecycle();
  }

  // --------------------------------------------------------------------------
  // spawn
  // --------------------------------------------------------------------------

  /**
   * Spawn a new agent (or reuse an idle one from the pool).
   *
   * Returns the AgentState immediately after the process is ready.
   * If `task` is provided, the agent starts executing it right away.
   */
  async spawn(
    type: AgentType,
    task?: string,
    options: SpawnOptions = {},
  ): Promise<AgentState> {
    const id = `agent-${randomBytes(4).toString('hex')}`;

    // Acquire a process (may fork a new child or reuse an idle one)
    const proc = await this.pool.acquire(type, id);

    // Register in lifecycle
    this.lifecycle.register(proc.config.id, 'idle');

    // Build state
    const state: AgentState = {
      id:              proc.config.id,
      type,
      status:          'idle',
      role:            options.role ?? getDefaultRole(type),
      currentTask:     undefined,
      namespace:       options.namespace,
      startedAt:       new Date(),
      lastActivityAt:  new Date(),
      completedTasks:  0,
      failedTasks:     0,
      totalTokensUsed: 0,
      pid:             proc.getPid(),
    };

    this.states.set(proc.config.id, state);
    this.emit('agent:spawned', { agentId: proc.config.id, type });

    // Optionally assign a task immediately
    if (task) {
      // Fire and forget — task runs asynchronously, caller can poll status
      this.assignTask(proc.config.id, task, options.namespace).catch(err => {
        this.emit('agent:error', { agentId: proc.config.id, error: err });
      });
    }

    return { ...state };
  }

  // --------------------------------------------------------------------------
  // assignTask
  // --------------------------------------------------------------------------

  /**
   * Send a task to a specific agent and wait for the result.
   *
   * Updates the agent state to 'busy' before sending and back to 'idle'
   * (or 'error') after completion.
   */
  async assignTask(
    agentId: string,
    description: string,
    namespace?: string,
    context?: string[],
  ): Promise<AgentResultPayload> {
    const state = this.states.get(agentId);
    if (!state) throw new Error(`Agent not found: ${agentId}`);
    if (state.status === 'terminated') throw new Error(`Agent ${agentId} is terminated`);
    if (state.status === 'busy') throw new Error(`Agent ${agentId} is already busy`);

    const proc = this.pool.get(agentId);
    if (!proc) throw new Error(`Agent process not found in pool: ${agentId}`);

    const taskId       = `task-${randomBytes(4).toString('hex')}`;
    const effectiveNs  = namespace ?? state.namespace ?? 'default';

    // Transition → busy
    this.updateStatus(agentId, 'busy');
    state.currentTask   = description;
    state.lastActivityAt = new Date();

    // ---- Phase 6: load shared namespace context from HybridBackend ----
    let memoryContext: string[] | undefined = context;
    if (!memoryContext || memoryContext.length === 0) {
      try {
        const backend = getHybridBackend();
        await backend.initialize();
        const relevant = await backend.hybridSearch(description, {
          k:      5,
          filter: { namespace: effectiveNs },
        });
        if (relevant.length > 0) {
          memoryContext = relevant.map(r => r.content);
        }
      } catch {
        // Non-fatal — proceed without memory context
      }
    }
    // -------------------------------------------------------------------

    const payload: AgentTaskPayload = {
      taskId,
      description,
      namespace: effectiveNs,
      context:   memoryContext,
    };

    try {
      const result = await proc.sendTask(payload);

      // Transition → idle
      this.updateStatus(agentId, 'idle');
      state.currentTask      = undefined;
      state.completedTasks++;
      state.totalTokensUsed += result.tokensUsed;
      state.lastActivityAt   = new Date();

      // ---- Phase 6: persist task result to HybridBackend ----
      if (result.result) {
        try {
          const backend = getHybridBackend();
          await backend.initialize();
          await backend.store({
            id:        generateMemoryId(),
            content:   result.result,
            type:      'result',
            namespace: effectiveNs,
            agentId,
            metadata:  { taskId, description, durationMs: result.durationMs },
            timestamp: new Date(),
            tier:      'episodic',
          });
        } catch {
          // Non-fatal — memory write failure does not fail the task
        }
      }
      // -------------------------------------------------------

      this.pool.release(agentId);
      this.emit('agent:taskComplete', { agentId, taskId, result });
      return result;

    } catch (err) {
      // Transition → idle (task failed but agent process still alive)
      this.updateStatus(agentId, 'idle');
      state.currentTask    = undefined;
      state.failedTasks++;
      state.lastActivityAt = new Date();

      this.pool.release(agentId);
      this.emit('agent:taskFailed', { agentId, taskId, error: err });
      throw err;
    }
  }

  // --------------------------------------------------------------------------
  // terminate
  // --------------------------------------------------------------------------

  /**
   * Terminate a specific agent process and remove it from the pool.
   */
  async terminate(agentId: string): Promise<void> {
    const state = this.states.get(agentId);
    if (!state) return;
    if (state.status === 'terminated') return;

    await this.pool.terminate(agentId);

    this.updateStatus(agentId, 'terminated');
    state.lastActivityAt = new Date();

    this.emit('agent:terminated', { agentId });
    // Keep state in map so callers can still read status after termination
  }

  /**
   * Terminate all agents.
   */
  async terminateAll(): Promise<void> {
    const ids = [...this.states.keys()];
    await Promise.all(ids.map(id => this.terminate(id)));
  }

  // --------------------------------------------------------------------------
  // Query
  // --------------------------------------------------------------------------

  getAgent(agentId: string): AgentState | undefined {
    const s = this.states.get(agentId);
    return s ? { ...s } : undefined;
  }

  listAgents(filter?: { status?: AgentStatus; type?: AgentType }): AgentState[] {
    let agents = [...this.states.values()];
    if (filter?.status) agents = agents.filter(a => a.status === filter.status);
    if (filter?.type)   agents = agents.filter(a => a.type   === filter.type);
    return agents.map(a => ({ ...a }));
  }

  getMetrics(): AgentMetrics {
    const all = [...this.states.values()];

    return {
      totalAgents:        all.length,
      idleAgents:         all.filter(a => a.status === 'idle').length,
      busyAgents:         all.filter(a => a.status === 'busy').length,
      errorAgents:        all.filter(a => a.status === 'error').length,
      terminatedAgents:   all.filter(a => a.status === 'terminated').length,
      totalTasksCompleted: all.reduce((s, a) => s + a.completedTasks,  0),
      totalTasksFailed:    all.reduce((s, a) => s + a.failedTasks,     0),
      totalTokensUsed:     all.reduce((s, a) => s + a.totalTokensUsed, 0),
    };
  }

  // --------------------------------------------------------------------------
  // Internal helpers
  // --------------------------------------------------------------------------

  private updateStatus(agentId: string, to: AgentStatus): void {
    const state = this.states.get(agentId);
    if (!state) return;

    const from = state.status;
    const ok   = this.lifecycle.transition(agentId, from, to);

    if (ok || to === 'terminated') {
      // Always allow forced termination regardless of lifecycle guard
      state.status = to;
    }
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createAgentManager(options?: AgentManagerOptions): AgentManager {
  return new AgentManager(options);
}
