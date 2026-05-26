/**
 * Buddy MCP Tools — Task Tools
 *
 * Tool group 6: tasks/create, tasks/list, tasks/status, tasks/cancel,
 *               tasks/assign, tasks/update, tasks/dependencies, tasks/results
 *
 * Phase 3: tasks/create now uses the real Router for automatic routing.
 * tasks/list, tasks/status, tasks/cancel etc. read from the same store
 * that TaskTracker writes.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { MCPTool } from '../mcp/types.js';
import { getRouter } from '../router/router.js';
import type { TaskType as RouterTaskType, TaskPriority as RouterPriority, AgentType as RouterAgentType } from '../router/types.js';
import { getBuddyDir } from '../utils/workspace-root.js';

// ============================================================================
// Storage
// ============================================================================

const getTasksDir = () => getBuddyDir('tasks');
const STORE_FILE = 'store.json';

export type TaskType     = 'code' | 'test' | 'review' | 'research' | 'docs' | 'deploy';
export type TaskPriority = 'low' | 'medium' | 'high' | 'critical';
export type TaskStatus   = 'pending' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface TaskRecord {
  id: string;
  description: string;
  type: TaskType;
  priority: TaskPriority;
  status: TaskStatus;
  assignedTo?: string;     // agentId or agentType
  dependencies: string[];  // task IDs
  deadline?: string;
  metadata?: Record<string, unknown>;
  progress?: number;       // 0–100
  result?: unknown;
  error?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
}

interface TaskStore {
  tasks: Record<string, TaskRecord>;
  version: string;
}

function tasksDir():  string { return resolve(getTasksDir()); }
function tasksPath(): string { return join(tasksDir(), STORE_FILE); }

function ensureDir(): void {
  if (!existsSync(tasksDir())) mkdirSync(tasksDir(), { recursive: true });
}

function load(): TaskStore {
  try {
    if (existsSync(tasksPath())) {
      return JSON.parse(readFileSync(tasksPath(), 'utf-8')) as TaskStore;
    }
  } catch { /* fall through */ }
  return { tasks: {}, version: '1.0.0' };
}

function save(store: TaskStore): void {
  ensureDir();
  writeFileSync(tasksPath(), JSON.stringify(store, null, 2), 'utf-8');
}

// ============================================================================
// Validation
// ============================================================================

const VALID_TYPES:     TaskType[]     = ['code', 'test', 'review', 'research', 'docs', 'deploy'];
const VALID_PRIORITIES: TaskPriority[] = ['low', 'medium', 'high', 'critical'];
const VALID_STATUSES:  TaskStatus[]   = ['pending', 'queued', 'running', 'completed', 'failed', 'cancelled'];

function assertString(value: unknown, field: string, max = 512): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > max)        throw new Error(`${field} exceeds max length ${max}`);
  return value;
}

// ============================================================================
// Tools
// ============================================================================

export const taskTools: MCPTool[] = [
  // --------------------------------------------------------------------------
  // tasks/create
  // --------------------------------------------------------------------------
  {
    name: 'tasks/create',
    description:
      'Create a new task in the Buddy task queue. ' +
      'Tasks are routed to agents automatically (Phase 3). ' +
      'Returns a task ID for tracking.',
    inputSchema: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          maxLength: 4096,
          description: 'What needs to be done',
        },
        type: {
          type: 'string',
          enum: VALID_TYPES,
          description: 'Task type: code, test, review, research, docs, deploy (default: code)',
        },
        priority: {
          type: 'string',
          enum: VALID_PRIORITIES,
          description: 'Priority: low, medium, high, critical (default: medium)',
        },
        assignTo: {
          type: 'string',
          description: 'Agent type or agent ID to assign to (optional — router picks if omitted)',
        },
        dependencies: {
          type: 'array',
          items: { type: 'string' },
          description: 'Task IDs this task depends on (must complete first)',
        },
        deadline: {
          type: 'string',
          description: 'ISO 8601 deadline timestamp (optional)',
        },
        metadata: {
          type: 'object',
          description: 'Arbitrary metadata',
        },
      },
      required: ['description'],
    },
    handler: async (input) => {
      const inp         = input as Record<string, unknown>;
      const description = assertString(inp.description, 'description', 4096);
      const type        = (VALID_TYPES.includes(inp.type as TaskType) ? inp.type : undefined) as TaskType | undefined;
      const priority    = (VALID_PRIORITIES.includes(inp.priority as TaskPriority) ? inp.priority : 'medium') as TaskPriority;
      const assignTo    = inp.assignTo   != null ? assertString(inp.assignTo, 'assignTo') : undefined;
      const deps        = Array.isArray(inp.dependencies) ? (inp.dependencies as string[]) : [];

      // Phase 3: route through real router + task tracker
      const router = getRouter();
      const task   = router.routeAndEnqueue(description, {
        type:     type as RouterTaskType | undefined,
        priority: priority as RouterPriority,
        metadata: { assignTo, dependencies: deps, deadline: inp.deadline },
      });

      return {
        id:           task.id,
        description:  task.description,
        type:         task.type,
        priority:     task.priority,
        status:       task.status,
        assignedTo:   assignTo,
        dependencies: deps,
        createdAt:    task.createdAt.toISOString(),
        routeResult: {
          agents:     task.routeResult?.agents,
          useSwarm:   task.routeResult?.useSwarm,
          topology:   task.routeResult?.topology,
          confidence: task.routeResult?.confidence,
          reason:     task.routeResult?.reason,
        },
      };
    },
    category: 'tasks',
    tags: ['tasks', 'create'],
  },

  // --------------------------------------------------------------------------
  // tasks/list
  // --------------------------------------------------------------------------
  {
    name: 'tasks/list',
    description: 'List tasks with optional filtering by status, type, or priority.',
    inputSchema: {
      type: 'object',
      properties: {
        status:   { type: 'string', enum: VALID_STATUSES, description: 'Filter by status' },
        type:     { type: 'string', enum: VALID_TYPES,    description: 'Filter by type' },
        priority: { type: 'string', enum: VALID_PRIORITIES, description: 'Filter by priority' },
        limit:    { type: 'number', minimum: 1, maximum: 200, description: 'Max results (default 50)' },
      },
    },
    handler: async (input) => {
      const inp   = input as Record<string, unknown>;
      const lim   = typeof inp.limit === 'number' ? Math.min(200, Math.max(1, inp.limit)) : 50;
      const store = load();
      let tasks   = Object.values(store.tasks);

      if (inp.status)   tasks = tasks.filter(t => t.status   === inp.status);
      if (inp.type)     tasks = tasks.filter(t => t.type     === inp.type);
      if (inp.priority) tasks = tasks.filter(t => t.priority === inp.priority);

      tasks = tasks
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, lim);

      return {
        tasks: tasks.map(t => ({
          id: t.id, description: t.description, type: t.type,
          priority: t.priority, status: t.status, assignedTo: t.assignedTo,
          progress: t.progress, createdAt: t.createdAt, updatedAt: t.updatedAt,
        })),
        total: tasks.length,
      };
    },
    category: 'tasks',
    tags: ['tasks', 'list'],
  },

  // --------------------------------------------------------------------------
  // tasks/status
  // --------------------------------------------------------------------------
  {
    name: 'tasks/status',
    description: 'Get the full status and details of a specific task by ID.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID' },
      },
      required: ['taskId'],
    },
    handler: async (input) => {
      const inp    = input as Record<string, unknown>;
      const taskId = assertString(inp.taskId, 'taskId', 64);
      const store  = load();
      const task   = store.tasks[taskId];

      if (!task) throw new Error(`Task not found: ${taskId}`);

      return {
        id: task.id, description: task.description, type: task.type,
        priority: task.priority, status: task.status, assignedTo: task.assignedTo,
        dependencies: task.dependencies, deadline: task.deadline,
        metadata: task.metadata, progress: task.progress,
        result: task.result, error: task.error,
        createdAt: task.createdAt, updatedAt: task.updatedAt,
        startedAt: task.startedAt, completedAt: task.completedAt,
      };
    },
    category: 'tasks',
    tags: ['tasks', 'status'],
  },

  // --------------------------------------------------------------------------
  // tasks/cancel
  // --------------------------------------------------------------------------
  {
    name: 'tasks/cancel',
    description: 'Cancel a pending or running task.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID to cancel' },
        reason: { type: 'string', maxLength: 512, description: 'Reason for cancellation (optional)' },
      },
      required: ['taskId'],
    },
    handler: async (input) => {
      const inp    = input as Record<string, unknown>;
      const taskId = assertString(inp.taskId, 'taskId', 64);
      const reason = inp.reason != null ? assertString(inp.reason, 'reason', 512) : undefined;

      const store = load();
      const task  = store.tasks[taskId];

      if (!task) throw new Error(`Task not found: ${taskId}`);
      if (['completed', 'failed', 'cancelled'].includes(task.status)) {
        return { taskId, status: task.status, message: `Task is already ${task.status}` };
      }

      task.status    = 'cancelled';
      task.error     = reason ?? 'Cancelled by user';
      task.updatedAt = new Date().toISOString();
      save(store);

      return { taskId, status: 'cancelled', reason, cancelledAt: task.updatedAt };
    },
    category: 'tasks',
    tags: ['tasks', 'cancel'],
  },

  // --------------------------------------------------------------------------
  // tasks/assign
  // --------------------------------------------------------------------------
  {
    name: 'tasks/assign',
    description: 'Assign or reassign a task to a specific agent.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId:  { type: 'string', description: 'Task ID' },
        agentId: { type: 'string', description: 'Agent ID or type to assign to' },
      },
      required: ['taskId', 'agentId'],
    },
    handler: async (input) => {
      const inp    = input as Record<string, unknown>;
      const taskId  = assertString(inp.taskId, 'taskId', 64);
      const agentId = assertString(inp.agentId, 'agentId', 64);

      const store = load();
      const task  = store.tasks[taskId];

      if (!task) throw new Error(`Task not found: ${taskId}`);
      if (task.status === 'completed' || task.status === 'cancelled') {
        throw new Error(`Cannot assign a ${task.status} task`);
      }

      const previous    = task.assignedTo;
      task.assignedTo   = agentId;
      task.status       = 'queued';
      task.updatedAt    = new Date().toISOString();
      save(store);

      return { taskId, assignedTo: agentId, previousAgent: previous, status: 'queued', assignedAt: task.updatedAt };
    },
    category: 'tasks',
    tags: ['tasks', 'assign'],
  },

  // --------------------------------------------------------------------------
  // tasks/update
  // --------------------------------------------------------------------------
  {
    name: 'tasks/update',
    description: 'Update task progress, status, or result. Used by agents to report progress.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId:   { type: 'string', description: 'Task ID' },
        status:   { type: 'string', enum: VALID_STATUSES, description: 'New status' },
        progress: { type: 'number', minimum: 0, maximum: 100, description: 'Progress percent 0–100' },
        result:   { type: 'object', description: 'Task result (for completed tasks)' },
        error:    { type: 'string', maxLength: 2048, description: 'Error message (for failed tasks)' },
      },
      required: ['taskId'],
    },
    handler: async (input) => {
      const inp    = input as Record<string, unknown>;
      const taskId = assertString(inp.taskId, 'taskId', 64);

      const store = load();
      const task  = store.tasks[taskId];

      if (!task) throw new Error(`Task not found: ${taskId}`);

      const now = new Date().toISOString();
      if (inp.status   && VALID_STATUSES.includes(inp.status as TaskStatus)) {
        task.status = inp.status as TaskStatus;
        if (inp.status === 'running'   && !task.startedAt)   task.startedAt   = now;
        if (inp.status === 'completed' && !task.completedAt) task.completedAt = now;
      }
      if (typeof inp.progress === 'number') task.progress = Math.min(100, Math.max(0, inp.progress));
      if (inp.result !== undefined) task.result = inp.result;
      if (inp.error  !== undefined) task.error  = assertString(inp.error, 'error', 2048);
      task.updatedAt = now;
      save(store);

      return { taskId, status: task.status, progress: task.progress, updatedAt: task.updatedAt };
    },
    category: 'tasks',
    tags: ['tasks', 'update'],
  },

  // --------------------------------------------------------------------------
  // tasks/dependencies
  // --------------------------------------------------------------------------
  {
    name: 'tasks/dependencies',
    description: 'Get the dependency graph for a task — which tasks must complete before it can run.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID' },
      },
      required: ['taskId'],
    },
    handler: async (input) => {
      const inp    = input as Record<string, unknown>;
      const taskId = assertString(inp.taskId, 'taskId', 64);

      const store = load();
      const task  = store.tasks[taskId];
      if (!task) throw new Error(`Task not found: ${taskId}`);

      const deps = task.dependencies
        .map(depId => store.tasks[depId])
        .filter(Boolean)
        .map(d => ({ id: d.id, description: d.description, status: d.status }));

      const blockedBy = deps.filter(d => !['completed'].includes(d.status));
      const ready     = blockedBy.length === 0;

      return { taskId, dependencies: deps, blockedBy, ready };
    },
    category: 'tasks',
    tags: ['tasks', 'dependencies'],
  },

  // --------------------------------------------------------------------------
  // tasks/results
  // --------------------------------------------------------------------------
  {
    name: 'tasks/results',
    description: 'Get the full results of a completed task.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID' },
      },
      required: ['taskId'],
    },
    handler: async (input) => {
      const inp    = input as Record<string, unknown>;
      const taskId = assertString(inp.taskId, 'taskId', 64);

      const store = load();
      const task  = store.tasks[taskId];
      if (!task) throw new Error(`Task not found: ${taskId}`);

      if (task.status !== 'completed' && task.status !== 'failed') {
        return { taskId, status: task.status, result: null, message: `Task is ${task.status}, not yet completed` };
      }

      return {
        taskId,
        status:      task.status,
        result:      task.result,
        error:       task.error,
        assignedTo:  task.assignedTo,
        startedAt:   task.startedAt,
        completedAt: task.completedAt,
        duration:    task.startedAt && task.completedAt
          ? new Date(task.completedAt).getTime() - new Date(task.startedAt).getTime()
          : null,
      };
    },
    category: 'tasks',
    tags: ['tasks', 'results'],
  },

  // --------------------------------------------------------------------------
  // tasks/route  (Phase 3 — dry-run routing without creating a task)
  // --------------------------------------------------------------------------
  {
    name: 'tasks/route',
    description:
      'Dry-run the router on a task description without creating a task. ' +
      'Returns which agent(s) would be selected, confidence, and reason. ' +
      'Useful for previewing routing decisions.',
    inputSchema: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          maxLength: 4096,
          description: 'Task description to route',
        },
        forceAgent: {
          type: 'string',
          enum: ['coder', 'tester', 'reviewer', 'architect', 'security', 'devops', 'researcher', 'docs', 'frontend', 'backend'],
          description: 'Override: force a specific agent type',
        },
        minConfidence: {
          type: 'number',
          minimum: 0,
          maximum: 1,
          description: 'Minimum confidence threshold (default 0)',
        },
      },
      required: ['description'],
    },
    handler: async (input) => {
      const inp         = input as Record<string, unknown>;
      const description = assertString(inp.description, 'description', 4096);

      const router = getRouter();
      const result = router.route(description, {
        forceAgent:    inp.forceAgent    as RouterAgentType | undefined,
        minConfidence: typeof inp.minConfidence === 'number' ? inp.minConfidence : undefined,
      });

      return {
        agents:     result.agents,
        useSwarm:   result.useSwarm,
        topology:   result.topology,
        confidence: result.confidence,
        reason:     result.reason,
        taskType:   result.taskType,
      };
    },
    category: 'tasks',
    tags: ['tasks', 'router', 'route'],
  },

  // --------------------------------------------------------------------------
  // tasks/router-stats  (Phase 3 — bandit + router learning stats)
  // --------------------------------------------------------------------------
  {
    name: 'tasks/router-stats',
    description:
      'Get router and bandit learning statistics: total routed, swarm vs single, ' +
      'average confidence, top agents, and per-agent UCB1 stats.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    handler: async () => {
      const router      = getRouter();
      const routerStats = router.getStats();
      const banditState = router.getBanditStats();

      return {
        router: routerStats,
        bandit: {
          totalDecisions: banditState.totalDecisions,
          // Include non-zero stats only
          stats: Object.fromEntries(
            Object.entries(banditState.stats)
              .filter(([, v]) => v.total > 0)
          ),
        },
      };
    },
    category: 'tasks',
    tags: ['tasks', 'router', 'stats'],
  },
];
