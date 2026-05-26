/**
 * Buddy Router — Task Tracker
 *
 * In-memory + file-based task state machine.
 * Persists to .buddy/tasks/store.json — compatible with Phase 2
 * task-tools.ts file format so the MCP tools read the same store.
 *
 * State machine:
 *   pending → routing → assigned → running → done
 *                                          ↘ failed
 *   (any) → cancelled
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Task, TaskType, TaskPriority, TaskStatus, RouteResult } from './types.js';
import { getBuddyDir } from '../utils/workspace-root.js';

// ============================================================================
// Storage — same path used by Phase 2 task-tools.ts
// ============================================================================

const getTasksDir = () => getBuddyDir('tasks');
const STORE_FILE = 'store.json';

interface TaskStore {
  tasks: Record<string, SerializedTask>;
  version: string;
}

/** On-disk representation (Date → ISO string). */
interface SerializedTask {
  id: string;
  description: string;
  type: TaskType;
  status: TaskStatus;
  priority: TaskPriority;
  assignedAgents: string[];
  routeResult?: RouteResult;
  deadline?: string;
  metadata?: Record<string, unknown>;
  result?: unknown;
  error?: string;
  progress?: number;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
}

function tasksDir():  string { return resolve(getTasksDir()); }
function tasksPath(): string { return join(tasksDir(), STORE_FILE); }

function ensureDir(): void {
  if (!existsSync(tasksDir())) mkdirSync(tasksDir(), { recursive: true });
}

function loadStore(): TaskStore {
  try {
    if (existsSync(tasksPath())) {
      return JSON.parse(readFileSync(tasksPath(), 'utf-8')) as TaskStore;
    }
  } catch { /* fall through */ }
  return { tasks: {}, version: '1.0.0' };
}

function saveStore(store: TaskStore): void {
  ensureDir();
  writeFileSync(tasksPath(), JSON.stringify(store, null, 2), 'utf-8');
}

// ============================================================================
// Serialisation helpers
// ============================================================================

function serialize(task: Task): SerializedTask {
  return {
    ...task,
    createdAt:    task.createdAt.toISOString(),
    updatedAt:    task.updatedAt.toISOString(),
    startedAt:    task.startedAt?.toISOString(),
    completedAt:  task.completedAt?.toISOString(),
  };
}

function deserialize(s: SerializedTask): Task {
  return {
    ...s,
    createdAt:   new Date(s.createdAt),
    updatedAt:   new Date(s.updatedAt),
    startedAt:   s.startedAt   ? new Date(s.startedAt)   : undefined,
    completedAt: s.completedAt ? new Date(s.completedAt) : undefined,
  };
}

// ============================================================================
// TaskTracker
// ============================================================================

export class TaskTracker {
  /** In-memory cache — source of truth during a server session. */
  private tasks = new Map<string, Task>();

  constructor() {
    this.loadFromDisk();
  }

  // --------------------------------------------------------------------------
  // CRUD
  // --------------------------------------------------------------------------

  /**
   * Create a new task and persist it.
   */
  create(description: string, options: Partial<Omit<Task, 'id' | 'createdAt' | 'updatedAt'>> = {}): Task {
    const id = `task-${randomBytes(6).toString('hex')}`;
    const now = new Date();

    const task: Task = {
      id,
      description,
      type:           options.type           ?? 'general',
      status:         options.status         ?? 'pending',
      priority:       options.priority       ?? 'medium',
      assignedAgents: options.assignedAgents ?? [],
      metadata:       options.metadata,
      deadline:       options.deadline,
      progress:       options.progress,
      createdAt:      now,
      updatedAt:      now,
    };

    this.tasks.set(id, task);
    this.persist();
    return task;
  }

  /**
   * Apply partial updates and persist.
   */
  update(id: string, updates: Partial<Task>): Task | undefined {
    const task = this.tasks.get(id);
    if (!task) return undefined;

    Object.assign(task, updates, { updatedAt: new Date() });
    this.persist();
    return task;
  }

  /**
   * Get a single task by ID.
   */
  get(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  /**
   * List tasks with optional filters.
   */
  list(filter?: { status?: TaskStatus; type?: TaskType; priority?: TaskPriority }): Task[] {
    let result = [...this.tasks.values()];

    if (filter?.status)   result = result.filter(t => t.status   === filter.status);
    if (filter?.type)     result = result.filter(t => t.type     === filter.type);
    if (filter?.priority) result = result.filter(t => t.priority === filter.priority);

    return result.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  // --------------------------------------------------------------------------
  // State machine transitions
  // --------------------------------------------------------------------------

  /** Move task to 'routing' state. */
  markRouting(id: string): Task | undefined {
    return this.update(id, { status: 'routing' });
  }

  /** Move task to 'assigned' with route result. */
  markAssigned(id: string, routeResult: RouteResult, agentIds: string[]): Task | undefined {
    return this.update(id, {
      status:         'assigned',
      routeResult,
      assignedAgents: agentIds,
    });
  }

  /** Move task to 'running'. */
  markRunning(id: string): Task | undefined {
    return this.update(id, { status: 'running', startedAt: new Date() });
  }

  /** Complete successfully. */
  complete(id: string, result: unknown): Task | undefined {
    return this.update(id, {
      status:      'done',
      result,
      progress:    100,
      completedAt: new Date(),
    });
  }

  /** Fail with an error message. */
  fail(id: string, error: string): Task | undefined {
    return this.update(id, {
      status:      'failed',
      error,
      completedAt: new Date(),
    });
  }

  /** Cancel a task. */
  cancel(id: string): Task | undefined {
    return this.update(id, {
      status:      'cancelled',
      completedAt: new Date(),
    });
  }

  /** Update progress (0–100). */
  setProgress(id: string, progress: number): Task | undefined {
    return this.update(id, { progress: Math.max(0, Math.min(100, progress)) });
  }

  // --------------------------------------------------------------------------
  // Stats
  // --------------------------------------------------------------------------

  stats(): {
    total: number;
    byStatus: Record<TaskStatus, number>;
    byType: Record<string, number>;
  } {
    const byStatus = {} as Record<TaskStatus, number>;
    const byType:   Record<string, number> = {};

    for (const task of this.tasks.values()) {
      byStatus[task.status] = (byStatus[task.status] ?? 0) + 1;
      byType[task.type]     = (byType[task.type]     ?? 0) + 1;
    }

    return { total: this.tasks.size, byStatus, byType };
  }

  // --------------------------------------------------------------------------
  // Persistence
  // --------------------------------------------------------------------------

  private persist(): void {
    const store: TaskStore = { tasks: {}, version: '1.0.0' };
    for (const [id, task] of this.tasks) {
      store.tasks[id] = serialize(task);
    }
    saveStore(store);
  }

  private loadFromDisk(): void {
    const store = loadStore();
    for (const raw of Object.values(store.tasks)) {
      const task = deserialize(raw);
      this.tasks.set(task.id, task);
    }
  }
}

export function createTaskTracker(): TaskTracker {
  return new TaskTracker();
}
