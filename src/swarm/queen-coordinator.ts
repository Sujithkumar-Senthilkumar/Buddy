/**
 * Buddy Swarm — Queen Coordinator
 *
 * Orchestrates task distribution to worker agents within a swarm.
 *
 * The "queen" in Buddy is NOT a separate agent process — it is a
 * coordination role played by the SwarmCoordinator itself. This class
 * encapsulates the task-assignment and parallel-execution logic as a
 * clean, testable separation.
 *
 * Responsibilities:
 *   1. Resolve task execution order (topological sort of dependencies)
 *   2. Assign tasks to agents using load-balanced allocation
 *   3. Execute tasks concurrently via Promise.all()
 *   4. Notify agents via MessageBus on task dispatch / result
 *
 * Phase 11 note:
 *   agentManager.assignTask() currently runs the Phase 4 stub executeTask().
 *   Once Phase 11 (Providers) wires real LLM calls, no changes are needed
 *   here — the interface is identical.
 */

import { randomBytes } from 'node:crypto';
import type { AgentManager } from '../agents/agent-manager.js';
import type { AgentType } from '../agents/types.js';
import type { MessageBus } from './message-bus.js';
import type {
  ExecuteTasksOptions,
  SwarmAgent,
  SwarmTask,
  SwarmTaskResult,
} from './types.js';

// ============================================================================
// QueenCoordinator
// ============================================================================

export class QueenCoordinator {
  constructor(
    private readonly agentManager: AgentManager,
    private readonly bus: MessageBus,
  ) {}

  // --------------------------------------------------------------------------
  // Dependency resolution (topological sort)
  // --------------------------------------------------------------------------

  /**
   * Return tasks in a valid execution order where every task's dependencies
   * appear before the task itself.
   *
   * Tasks with circular or unresolvable dependencies are appended at the end
   * rather than dropped — the caller sees them as failed.
   */
  resolveOrder(tasks: SwarmTask[]): SwarmTask[] {
    const completed  = new Set<string>();
    const result:    SwarmTask[] = [];
    const remaining: SwarmTask[] = [...tasks];

    // Upper bound on iterations to avoid infinite loops with real circular deps
    let maxIterations = tasks.length * tasks.length + 1;

    while (remaining.length > 0 && maxIterations-- > 0) {
      const idx = remaining.findIndex(t =>
        t.dependencies.every(dep => completed.has(dep)),
      );

      if (idx < 0) break; // no progress — circular or unresolvable

      const task = remaining.splice(idx, 1)[0];
      result.push(task);
      completed.add(task.id);
    }

    // Append anything that could not be resolved (circular deps)
    result.push(...remaining);
    return result;
  }

  // --------------------------------------------------------------------------
  // Load-balanced assignment
  // --------------------------------------------------------------------------

  /**
   * Assign each task to the worker with the lowest current task count.
   * Tasks with a required `agentType` are only assigned to matching workers.
   *
   * Returns a Map<taskId, agentId>.
   * Tasks with no suitable worker are not included in the map — the executor
   * will produce a 'failed' result for them.
   */
  assignTasks(
    tasks:   SwarmTask[],
    workers: SwarmAgent[],
  ): Map<string, string> {
    const assignments = new Map<string, string>();

    // Track load in a mutable copy so assignments within the same batch
    // don't all pile onto the initially-least-loaded agent.
    const loads = new Map<string, number>(
      workers.map(w => [w.id, w.taskCount]),
    );

    for (const task of tasks) {
      // Filter by type constraint and availability
      const candidates = workers.filter(w => {
        if (task.agentType && w.type !== (task.agentType as AgentType)) return false;
        return w.status === 'active' || w.status === 'idle';
      });

      if (candidates.length === 0) continue;

      // Pick the candidate with the lowest load
      const best = candidates.reduce((min, w) =>
        (loads.get(w.id) ?? 0) < (loads.get(min.id) ?? 0) ? w : min,
      );

      assignments.set(task.id, best.id);
      loads.set(best.id, (loads.get(best.id) ?? 0) + 1);
    }

    return assignments;
  }

  // --------------------------------------------------------------------------
  // Concurrent execution
  // --------------------------------------------------------------------------

  /**
   * Execute tasks concurrently against real AgentProcess instances.
   *
   * Execution flow:
   *   1. Resolve dependency order (topological sort)
   *   2. Assign tasks to agents (load-balanced)
   *   3. Chunk by concurrency limit (default: unlimited — all in parallel)
   *   4. Run each chunk with Promise.all()
   *   5. Return SwarmTaskResult[] (one per task)
   */
  async executeConcurrently(
    tasks:   SwarmTask[],
    workers: SwarmAgent[],
    options: ExecuteTasksOptions = {},
  ): Promise<SwarmTaskResult[]> {
    const ordered     = this.resolveOrder(tasks);
    const assignments = this.assignTasks(ordered, workers);
    const results:    SwarmTaskResult[] = [];

    const run = async (task: SwarmTask): Promise<SwarmTaskResult> => {
      const agentId = assignments.get(task.id);

      if (!agentId) {
        task.status = 'failed';
        return {
          taskId:   task.id,
          agentId:  'unassigned',
          status:   'failed',
          output:   null,
          error:    `No suitable ${task.agentType ?? 'any'} agent available`,
          duration: 0,
        };
      }

      const start = Date.now();
      task.status     = 'running';
      task.startedAt  = new Date();
      task.assignedTo = agentId;

      // Notify the worker via message bus
      this.bus.send({
        id:        randomBytes(4).toString('hex'),
        from:      'queen',
        to:        agentId,
        type:      'task',
        payload:   { taskId: task.id, description: task.description },
        timestamp: new Date(),
      });

      try {
        const result = await this.agentManager.assignTask(
          agentId,
          task.description,
          options.namespace,
        );

        const duration = Date.now() - start;
        task.status      = 'done';
        task.completedAt = new Date();

        const taskResult: SwarmTaskResult = {
          taskId:  task.id,
          agentId,
          status:  'completed',
          output:  result,
          duration,
        };
        task.result = taskResult;

        // Report back to queen
        this.bus.send({
          id:        randomBytes(4).toString('hex'),
          from:      agentId,
          to:        'queen',
          type:      'result',
          payload:   taskResult,
          timestamp: new Date(),
        });

        return taskResult;

      } catch (err) {
        const duration = Date.now() - start;
        task.status      = 'failed';
        task.completedAt = new Date();

        const taskResult: SwarmTaskResult = {
          taskId:  task.id,
          agentId,
          status:  'failed',
          output:  null,
          error:   err instanceof Error ? err.message : String(err),
          duration,
        };
        task.result = taskResult;
        return taskResult;
      }
    };

    // Respect concurrency limit — run in chunks
    const concurrency = options.concurrency ?? ordered.length;
    const safeLimit   = Math.max(1, concurrency);

    for (let i = 0; i < ordered.length; i += safeLimit) {
      const chunk        = ordered.slice(i, i + safeLimit);
      const chunkResults = await Promise.all(chunk.map(t => run(t)));
      results.push(...chunkResults);
    }

    return results;
  }
}

export function createQueenCoordinator(
  agentManager: AgentManager,
  bus: MessageBus,
): QueenCoordinator {
  return new QueenCoordinator(agentManager, bus);
}
