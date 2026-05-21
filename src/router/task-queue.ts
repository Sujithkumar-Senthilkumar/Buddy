/**
 * Buddy Router — Task Queue
 *
 * Priority-ordered in-memory queue.
 * Priority order: critical → high → medium → low
 *
 * Tasks at the same priority are ordered FIFO by insertion time.
 */

import type { Task, TaskPriority } from './types.js';

// ============================================================================
// Priority weights (lower number = dequeued first)
// ============================================================================

const PRIORITY_ORDER: Record<TaskPriority, number> = {
  critical: 0,
  high:     1,
  medium:   2,
  low:      3,
};

// ============================================================================
// TaskQueue
// ============================================================================

export class TaskQueue {
  /** Waiting tasks not yet dispatched. */
  private queue: Task[] = [];
  /** Tasks currently being processed, keyed by ID. */
  private processing = new Map<string, Task>();

  // --------------------------------------------------------------------------
  // Enqueue / dequeue
  // --------------------------------------------------------------------------

  /**
   * Add a task to the queue. Maintains priority order.
   */
  enqueue(task: Task): void {
    this.queue.push(task);
    this.queue.sort(
      (a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]
    );
  }

  /**
   * Remove and return the highest-priority task.
   * Returns undefined when the queue is empty.
   */
  dequeue(): Task | undefined {
    const task = this.queue.shift();
    if (task) {
      this.processing.set(task.id, task);
    }
    return task;
  }

  /**
   * Peek at the next task without removing it.
   */
  peek(): Task | undefined {
    return this.queue[0];
  }

  // --------------------------------------------------------------------------
  // In-progress management
  // --------------------------------------------------------------------------

  /**
   * Mark a task as done / failed / cancelled — removes from processing map.
   */
  complete(taskId: string): void {
    this.processing.delete(taskId);
  }

  /**
   * Returns a task currently being processed.
   */
  getProcessing(taskId: string): Task | undefined {
    return this.processing.get(taskId);
  }

  // --------------------------------------------------------------------------
  // Queries
  // --------------------------------------------------------------------------

  /** Number of tasks waiting to be dequeued. */
  size(): number {
    return this.queue.length;
  }

  /** Number of tasks currently being processed. */
  processingCount(): number {
    return this.processing.size;
  }

  /** Tasks ordered by priority (snapshot). */
  getByPriority(): Task[] {
    return [...this.queue];
  }

  /** All processing tasks (snapshot). */
  getProcessingList(): Task[] {
    return [...this.processing.values()];
  }

  /** Find a queued task by ID. */
  find(taskId: string): Task | undefined {
    return this.queue.find(t => t.id === taskId);
  }

  /**
   * Remove a task from the waiting queue (cancel before dispatch).
   * Returns true if found and removed.
   */
  remove(taskId: string): boolean {
    const idx = this.queue.findIndex(t => t.id === taskId);
    if (idx === -1) return false;
    this.queue.splice(idx, 1);
    return true;
  }

  /** Drain the entire queue and return all tasks. */
  clear(): Task[] {
    const drained = [...this.queue];
    this.queue = [];
    return drained;
  }

  /** Combined stats. */
  stats(): { queued: number; processing: number; total: number } {
    return {
      queued:     this.queue.length,
      processing: this.processing.size,
      total:      this.queue.length + this.processing.size,
    };
  }
}

export function createTaskQueue(): TaskQueue {
  return new TaskQueue();
}
