/**
 * Buddy Agent Lifecycle — State Machine
 *
 * Guards valid AgentStatus transitions and records history per agent.
 *
 * Valid transitions:
 *
 *   spawning  → idle          (process started and signalled ready)
 *   spawning  → error         (process crashed before ready)
 *   idle      → busy          (task assigned)
 *   idle      → terminated    (explicit terminate() call)
 *   busy      → idle          (task completed or failed — agent still alive)
 *   busy      → error         (unrecoverable crash while executing)
 *   busy      → terminated    (forced terminate while busy)
 *   error     → terminated    (clean up a broken agent)
 *   terminated → (none)       (terminal state)
 */

import type { AgentStatus } from './types.js';

// ============================================================================
// Transition table
// ============================================================================

const VALID: Record<AgentStatus, ReadonlySet<AgentStatus>> = {
  spawning:   new Set<AgentStatus>(['idle', 'error']),
  idle:       new Set<AgentStatus>(['busy', 'terminated']),
  busy:       new Set<AgentStatus>(['idle', 'error', 'terminated']),
  error:      new Set<AgentStatus>(['terminated']),
  terminated: new Set<AgentStatus>([]),
};

// ============================================================================
// AgentLifecycle
// ============================================================================

export class AgentLifecycle {
  /** Full status history per agent ID. */
  private readonly history = new Map<string, AgentStatus[]>();

  // --------------------------------------------------------------------------
  // Registration
  // --------------------------------------------------------------------------

  /**
   * Register a new agent and set its initial status in history.
   * Must be called before transition() for a given agent.
   */
  register(agentId: string, initial: AgentStatus = 'spawning'): void {
    if (!this.history.has(agentId)) {
      this.history.set(agentId, [initial]);
    }
  }

  /**
   * Remove an agent's history (called after termination).
   */
  remove(agentId: string): void {
    this.history.delete(agentId);
  }

  // --------------------------------------------------------------------------
  // Transitions
  // --------------------------------------------------------------------------

  /**
   * Attempt to transition agentId from `from` to `to`.
   * Returns `true` on success, `false` if the transition is invalid.
   *
   * Also accepts transitions where the current recorded status differs from
   * `from` — in that case the recorded status is authoritative and `from`
   * acts as a hint only. If `from` does not match, the method still attempts
   * the transition from the actual current status.
   */
  transition(agentId: string, from: AgentStatus, to: AgentStatus): boolean {
    const history = this.history.get(agentId);
    if (!history) return false;

    const current = history[history.length - 1] ?? from;

    if (!this.canTransition(current, to)) return false;

    history.push(to);
    return true;
  }

  /**
   * Check whether a transition between two statuses is valid.
   */
  canTransition(from: AgentStatus, to: AgentStatus): boolean {
    return VALID[from]?.has(to) ?? false;
  }

  // --------------------------------------------------------------------------
  // Queries
  // --------------------------------------------------------------------------

  /**
   * Get the current status of an agent.
   */
  current(agentId: string): AgentStatus | undefined {
    const h = this.history.get(agentId);
    return h ? h[h.length - 1] : undefined;
  }

  /**
   * Get the full status history for an agent.
   */
  getHistory(agentId: string): AgentStatus[] {
    return [...(this.history.get(agentId) ?? [])];
  }

  /**
   * Return all tracked agent IDs.
   */
  agentIds(): string[] {
    return [...this.history.keys()];
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createAgentLifecycle(): AgentLifecycle {
  return new AgentLifecycle();
}
