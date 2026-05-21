/**
 * Buddy Intelligence — Trajectory Tracker (Phase 8)
 *
 * Records every agent action step-by-step into in-memory trajectories.
 * Equivalent to Ruflo's hooks_intelligence_trajectory-start/step/end.
 *
 * Lives entirely in memory (Map). The SONAManager persists completed
 * trajectories to disk via PersistentSONAState after learning.
 */

import { randomBytes } from 'node:crypto';
import type {
  AgentType,
  Trajectory,
  TrajectoryStep,
  TrajectoryVerdict,
  TrajectoryMetrics,
} from './types.js';

// ============================================================================
// TrajectoryTracker
// ============================================================================

export class TrajectoryTracker {
  private readonly trajectories = new Map<string, Trajectory>();

  // --------------------------------------------------------------------------
  // begin
  // --------------------------------------------------------------------------

  /**
   * Start recording a new trajectory.
   * Returns the trajectoryId — pass to step() for each agent action.
   */
  begin(
    agentId: string,
    agentType: AgentType,
    context: Record<string, unknown> = {},
  ): string {
    const id: string = `traj-${randomBytes(6).toString('hex')}`;
    const sessionId  = context['sessionId'] as string | undefined
      ?? `sess-${randomBytes(4).toString('hex')}`;

    const traj: Trajectory = {
      id,
      sessionId,
      agentId,
      agentType,
      startedAt: new Date(),
      steps:     [],
      context,
    };

    this.trajectories.set(id, traj);
    return id;
  }

  // --------------------------------------------------------------------------
  // step
  // --------------------------------------------------------------------------

  /**
   * Record one action step on an active trajectory.
   * reward: -1 to 1 (negative = harmful, 0 = neutral, positive = useful).
   */
  step(
    trajectoryId: string,
    action: string,
    options: {
      observation?: string;
      reward?: number;
      metadata?: Record<string, unknown>;
    } = {},
  ): TrajectoryStep {
    const traj = this.require(trajectoryId);
    if (traj.verdict !== undefined) {
      throw new Error(
        `Trajectory ${trajectoryId} is already ended (verdict: ${traj.verdict})`,
      );
    }

    const rewardClamped =
      options.reward !== undefined
        ? Math.max(-1, Math.min(1, options.reward))
        : undefined;

    const step: TrajectoryStep = {
      id:          `step-${randomBytes(3).toString('hex')}`,
      action,
      observation: options.observation,
      reward:      rewardClamped,
      timestamp:   new Date(),
      metadata:    options.metadata,
    };

    traj.steps.push(step);
    return step;
  }

  // --------------------------------------------------------------------------
  // addContext
  // --------------------------------------------------------------------------

  /** Merge additional context into an active trajectory. */
  addContext(trajectoryId: string, extra: Record<string, unknown>): void {
    const traj = this.require(trajectoryId);
    traj.context = { ...traj.context, ...extra };
  }

  // --------------------------------------------------------------------------
  // end
  // --------------------------------------------------------------------------

  /**
   * Finalise a trajectory with a verdict and compute metrics.
   * After this call the trajectory is immutable.
   */
  end(trajectoryId: string, verdict: TrajectoryVerdict): Trajectory {
    const traj = this.require(trajectoryId);
    if (traj.verdict !== undefined) {
      throw new Error(
        `Trajectory ${trajectoryId} already ended with verdict: ${traj.verdict}`,
      );
    }

    const now   = new Date();
    const durMs = now.getTime() - traj.startedAt.getTime();

    traj.endedAt = now;
    traj.verdict = verdict;
    traj.metrics = this.computeMetrics(traj.steps, durMs);

    return traj;
  }

  // --------------------------------------------------------------------------
  // Accessors
  // --------------------------------------------------------------------------

  get(id: string): Trajectory | undefined {
    return this.trajectories.get(id);
  }

  list(filter?: {
    agentType?: AgentType;
    verdict?:   TrajectoryVerdict | 'active';
  }): Trajectory[] {
    let all = Array.from(this.trajectories.values());

    if (filter?.agentType) {
      all = all.filter(t => t.agentType === filter.agentType);
    }

    if (filter?.verdict === 'active') {
      all = all.filter(t => t.verdict === undefined);
    } else if (filter?.verdict) {
      all = all.filter(t => t.verdict === filter.verdict);
    }

    return all.sort(
      (a, b) => b.startedAt.getTime() - a.startedAt.getTime(),
    );
  }

  /** Active (unended) trajectories only. */
  active(): Trajectory[] {
    return this.list({ verdict: 'active' });
  }

  /** Completed trajectories with a verdict. */
  completed(): Trajectory[] {
    return Array.from(this.trajectories.values()).filter(
      t => t.verdict !== undefined,
    );
  }

  totalCount(): number {
    return this.trajectories.size;
  }

  /** Remove all trajectories (testing / reset). */
  clear(): void {
    this.trajectories.clear();
  }

  // --------------------------------------------------------------------------
  // Private
  // --------------------------------------------------------------------------

  private require(id: string): Trajectory {
    const traj = this.trajectories.get(id);
    if (!traj) throw new Error(`Trajectory not found: ${id}`);
    return traj;
  }

  private computeMetrics(
    steps:  TrajectoryStep[],
    durMs:  number,
  ): TrajectoryMetrics {
    const withReward = steps.filter(s => s.reward !== undefined);
    const avgStep    = steps.length > 0 ? durMs / steps.length : 0;

    return {
      totalSteps:        steps.length,
      duration:          durMs,
      avgStepDuration:   avgStep,
      learningTriggered: false,   // set to true by SONAManager after learn()
    };
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createTrajectoryTracker(): TrajectoryTracker {
  return new TrajectoryTracker();
}
