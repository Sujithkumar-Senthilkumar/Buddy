/**
 * Buddy Agent Pool
 *
 * Maintains a bounded pool of AgentProcess instances.
 *
 * Pool behaviour:
 *  - Reuse an unoccupied process of the same type when one exists
 *  - Spawn a new process if no idle match is available
 *  - When the pool is full (maxSize), evict the oldest unoccupied process
 *    before spawning a new one
 *  - Track which agents are currently executing tasks (occupied set)
 *
 * Thread safety:
 *  - All operations are synchronous except acquire() (which awaits fork)
 *  - acquire() is guarded by a serialisation mutex so concurrent callers
 *    queue rather than double-spawn
 */

import { randomBytes } from 'node:crypto';
import { AgentProcess, createAgentProcess } from './agent-process.js';
import type { AgentConfig, AgentType } from './types.js';
import { getDefaultRole } from './types/index.js';

// ============================================================================
// Constants
// ============================================================================

const DEFAULT_MAX_SIZE = 20;

// ============================================================================
// Pool
// ============================================================================

export class AgentPool {
  /** All processes keyed by agent ID. */
  private readonly processes = new Map<string, AgentProcess>();
  /** Set of agent IDs currently executing a task. */
  private readonly occupied  = new Set<string>();
  /** Spawn timestamps (agent ID → Date) for eviction ordering. */
  private readonly spawnedAt = new Map<string, Date>();

  private readonly maxSize: number;

  /** Simple mutex: chains acquire() calls so only one fork runs at a time. */
  private acquireChain: Promise<unknown> = Promise.resolve();

  constructor(maxSize = DEFAULT_MAX_SIZE) {
    this.maxSize = maxSize;
  }

  // --------------------------------------------------------------------------
  // acquire / release / terminate
  // --------------------------------------------------------------------------

  /**
   * Get an AgentProcess for the requested type.
   *
   * 1. Returns an existing idle process of the same type if available.
   * 2. Otherwise evicts the oldest idle process if the pool is full.
   * 3. Forks a new process and waits for it to become ready.
   *
   * The caller MUST call release(agentId) when the task is complete,
   * regardless of success or failure, so the process can be reused.
   */
  acquire(type: AgentType, overrideId?: string): Promise<AgentProcess> {
    // Serialise all acquire() calls to prevent race-condition double-spawn
    this.acquireChain = this.acquireChain.then(() => this.doAcquire(type, overrideId));
    return this.acquireChain as Promise<AgentProcess>;
  }

  private async doAcquire(type: AgentType, overrideId?: string): Promise<AgentProcess> {
    // 1. Reuse an existing idle process of the same type
    const idle = this.getIdle(type);
    if (idle) {
      this.occupied.add(idle.config.id);
      return idle;
    }

    // 2. Evict the oldest idle process if the pool is full
    if (this.processes.size >= this.maxSize) {
      const toEvict = this.getOldestIdle();
      if (toEvict) {
        await this.terminate(toEvict.config.id);
      }
      // If no idle process to evict, the pool is 100% occupied — still spawn
      // (pool will temporarily exceed maxSize; this is intentional rather than
      // blocking the caller indefinitely)
    }

    // 3. Spawn a new process
    const id     = overrideId ?? `agent-${randomBytes(4).toString('hex')}`;
    const config: AgentConfig = {
      id,
      type,
      role: getDefaultRole(type),
    };

    const proc = createAgentProcess(config);
    await proc.start();

    // Attach a default error handler so that agent errors that arrive outside
    // of a pending-task window (e.g. late async errors) never propagate to
    // Node's uncaught-exception handler and crash the MCP server.
    proc.on('error', (_err: Error) => { /* swallowed — caller receives error via rejected promise */ });

    this.processes.set(id, proc);
    this.spawnedAt.set(id, new Date());
    this.occupied.add(id);

    return proc;
  }

  /**
   * Mark an agent as no longer executing a task (returns it to idle state).
   */
  release(agentId: string): void {
    this.occupied.delete(agentId);
  }

  /**
   * Terminate an agent and remove it from the pool.
   */
  async terminate(agentId: string): Promise<void> {
    const proc = this.processes.get(agentId);
    if (!proc) return;

    await proc.terminate();
    this.processes.delete(agentId);
    this.occupied.delete(agentId);
    this.spawnedAt.delete(agentId);
  }

  /**
   * Terminate all agents in the pool.
   */
  async terminateAll(): Promise<void> {
    const ids = [...this.processes.keys()];
    await Promise.all(ids.map(id => this.terminate(id)));
  }

  // --------------------------------------------------------------------------
  // Query helpers
  // --------------------------------------------------------------------------

  /**
   * Return an idle (unoccupied) process of the given type, or undefined.
   */
  getIdle(type: AgentType): AgentProcess | undefined {
    for (const proc of this.processes.values()) {
      if (proc.config.type === type && !this.occupied.has(proc.config.id) && proc.isAlive()) {
        return proc;
      }
    }
    return undefined;
  }

  /**
   * Return the oldest idle (unoccupied) process across all types, or undefined.
   * Used for eviction when the pool is full.
   */
  private getOldestIdle(): AgentProcess | undefined {
    let oldest: AgentProcess | undefined;
    let oldestTime = Infinity;

    for (const proc of this.processes.values()) {
      if (this.occupied.has(proc.config.id)) continue;
      if (!proc.isAlive()) continue;

      const t = this.spawnedAt.get(proc.config.id)?.getTime() ?? Infinity;
      if (t < oldestTime) {
        oldestTime = t;
        oldest = proc;
      }
    }

    return oldest;
  }

  getAll(): AgentProcess[] {
    return [...this.processes.values()];
  }

  getByType(type: AgentType): AgentProcess[] {
    return [...this.processes.values()].filter(p => p.config.type === type);
  }

  get(agentId: string): AgentProcess | undefined {
    return this.processes.get(agentId);
  }

  size(): number {
    return this.processes.size;
  }

  idleCount(): number {
    let n = 0;
    for (const proc of this.processes.values()) {
      if (!this.occupied.has(proc.config.id) && proc.isAlive()) n++;
    }
    return n;
  }

  busyCount(): number {
    return this.occupied.size;
  }

  isOccupied(agentId: string): boolean {
    return this.occupied.has(agentId);
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createAgentPool(maxSize?: number): AgentPool {
  return new AgentPool(maxSize);
}
