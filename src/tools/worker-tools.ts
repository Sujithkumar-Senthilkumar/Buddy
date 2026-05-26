/**
 * Buddy MCP Tools — Worker Tools
 *
 * Tool group 9: worker/dispatch, worker/status, worker/cancel,
 *               worker/triggers, worker/detect-triggers, worker/results, worker/stats
 *
 * Phase 9: worker/dispatch now routes through the real HooksDaemon.
 * File-based state retained for status/cancel/results lookups.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { MCPTool } from '../mcp/types.js';
import { getHooksDaemon } from '../hooks/index.js';
import { getBuddyDir } from '../utils/workspace-root.js';

// ============================================================================
// Storage
// ============================================================================

const getWorkersDir = () => getBuddyDir('workers');
const STATE_FILE  = 'state.json';

export type WorkerType =
  | 'audit'          // security audit
  | 'test-gap'       // find untested code
  | 'lint'           // run linter
  | 'optimize'       // suggest optimizations
  | 'doc-gen'        // auto-generate docs
  | 'dependency'     // check dependency updates
  | 'coverage'       // check test coverage
  | 'perf-profile'   // performance profiling
  | 'dead-code'      // find dead code
  | 'type-check'     // TypeScript type check
  | 'sona-learn'     // SONA learning cycle
  | 'memory-consolidate'; // deduplicate/compress memories

export type WorkerStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface WorkerRecord {
  id: string;
  type: WorkerType;
  status: WorkerStatus;
  context?: Record<string, unknown>;
  result?: unknown;
  error?: string;
  progress?: number;
  dispatchedAt: string;
  updatedAt: string;
  completedAt?: string;
  durationMs?: number;
}

interface WorkerStats {
  totalDispatched: number;
  byType:    Record<string, number>;
  completed: number;
  failed:    number;
  avgDurationMs: number;
}

interface WorkerState {
  workers:  Record<string, WorkerRecord>;
  stats:    WorkerStats;
  version:  string;
}

function workersDir():  string { return resolve(getWorkersDir()); }
function workersPath(): string { return join(workersDir(), STATE_FILE); }

function ensureDir(): void {
  if (!existsSync(workersDir())) mkdirSync(workersDir(), { recursive: true });
}

function load(): WorkerState {
  try {
    if (existsSync(workersPath())) {
      return JSON.parse(readFileSync(workersPath(), 'utf-8')) as WorkerState;
    }
  } catch { /* fall through */ }
  return {
    workers: {},
    stats: { totalDispatched: 0, byType: {}, completed: 0, failed: 0, avgDurationMs: 0 },
    version: '1.0.0',
  };
}

function save(state: WorkerState): void {
  ensureDir();
  writeFileSync(workersPath(), JSON.stringify(state, null, 2), 'utf-8');
}

// ============================================================================
// Auto-trigger definitions
// ============================================================================

interface TriggerDef {
  workerType: WorkerType;
  condition:  string;
  description: string;
}

const TRIGGER_DEFS: TriggerDef[] = [
  { workerType: 'audit',        condition: 'file_save:*.ts',       description: 'Security audit on TypeScript file save' },
  { workerType: 'test-gap',     condition: 'file_save:src/**/*.ts', description: 'Test gap detection on source file save' },
  { workerType: 'lint',         condition: 'file_save:*.{ts,js}',   description: 'Lint check on JS/TS file save' },
  { workerType: 'type-check',   condition: 'file_save:*.ts',        description: 'TypeScript type check on file save' },
  { workerType: 'doc-gen',      condition: 'task_complete:docs',    description: 'Auto-generate docs after docs task completes' },
  { workerType: 'sona-learn',   condition: 'task_complete:any',     description: 'SONA learning cycle after any task completes' },
  { workerType: 'memory-consolidate', condition: 'session_end',     description: 'Consolidate memories at session end' },
  { workerType: 'dead-code',    condition: 'schedule:daily',        description: 'Daily dead code scan' },
  { workerType: 'coverage',     condition: 'task_complete:test',    description: 'Coverage check after test task' },
  { workerType: 'optimize',     condition: 'schedule:weekly',       description: 'Weekly performance optimization suggestions' },
  { workerType: 'dependency',   condition: 'schedule:daily',        description: 'Daily dependency update check' },
  { workerType: 'perf-profile', condition: 'manual',                description: 'Manual performance profiling' },
];

const VALID_WORKER_TYPES: WorkerType[] = TRIGGER_DEFS.map(t => t.workerType);

// ============================================================================
// Validation
// ============================================================================

function assertString(value: unknown, field: string, max = 256): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > max)        throw new Error(`${field} exceeds max length ${max}`);
  return value;
}

// ============================================================================
// Tools
// ============================================================================

export const workerTools: MCPTool[] = [
  // --------------------------------------------------------------------------
  // worker/dispatch
  // --------------------------------------------------------------------------
  {
    name: 'worker/dispatch',
    description:
      'Dispatch a background worker. Workers run automatically without blocking the main thread. ' +
      'Available types: audit, test-gap, lint, optimize, doc-gen, dependency, coverage, ' +
      'perf-profile, dead-code, type-check, sona-learn, memory-consolidate.',
    inputSchema: {
      type: 'object',
      properties: {
        workerType: {
          type: 'string',
          enum: VALID_WORKER_TYPES,
          description: 'Type of worker to dispatch',
        },
        context: {
          type: 'object',
          description: 'Context for the worker (e.g. { file: "src/auth.ts" } for audit)',
        },
        priority: {
          type: 'string',
          enum: ['low', 'normal', 'high'],
          description: 'Dispatch priority (default: normal)',
        },
      },
      required: ['workerType'],
    },
    handler: async (input) => {
      const inp        = input as Record<string, unknown>;
      const workerType = inp.workerType as string;

      if (!VALID_WORKER_TYPES.includes(workerType as WorkerType)) {
        throw new Error(`Invalid workerType: ${workerType}. Valid: ${VALID_WORKER_TYPES.join(', ')}`);
      }

      const id  = `worker-${randomBytes(4).toString('hex')}`;
      const now = new Date().toISOString();

      // Register in file-based state so status/results can be queried later
      const state = load();
      const record: WorkerRecord = {
        id,
        type:        workerType as WorkerType,
        status:      'running',
        context:     inp.context as Record<string, unknown> | undefined,
        dispatchedAt: now,
        updatedAt:   now,
      };
      state.workers[id] = record;
      state.stats.totalDispatched++;
      state.stats.byType[workerType] = (state.stats.byType[workerType] ?? 0) + 1;
      save(state);

      // Dispatch to real HooksDaemon — non-blocking, runs in background
      const daemon = getHooksDaemon();
      const workerCtx = inp.context as Record<string, unknown> | undefined;
      daemon.dispatchWorker(workerType as WorkerType, {
        file:     workerCtx?.['file'] as string | undefined,
        taskId:   workerCtx?.['taskId'] as string | undefined,
        metadata: workerCtx,
      }).then(result => {
        // Update file-based state with final result
        const s = load();
        const w = s.workers[id];
        if (w) {
          w.status      = result.success ? 'completed' : 'failed';
          w.result      = result.output;
          w.error       = result.error;
          w.durationMs  = result.duration;
          w.completedAt = result.completedAt;
          w.updatedAt   = result.completedAt;
          w.progress    = 100;
          if (result.success) s.stats.completed++;
          else                s.stats.failed++;
          save(s);
        }
      }).catch(() => {/* worker errors are swallowed — best-effort */});

      return {
        workerId:    id,
        type:        workerType,
        status:      'running',
        dispatchedAt: now,
        note: 'Worker dispatched to real HooksDaemon (Phase 9). Use worker/status to poll.',
      };
    },
    category: 'worker',
    tags: ['worker', 'dispatch'],
  },

  // --------------------------------------------------------------------------
  // worker/status
  // --------------------------------------------------------------------------
  {
    name: 'worker/status',
    description: 'Get the current status and progress of a dispatched worker.',
    inputSchema: {
      type: 'object',
      properties: {
        workerId: { type: 'string', description: 'Worker ID from worker/dispatch' },
      },
      required: ['workerId'],
    },
    handler: async (input) => {
      const inp      = input as Record<string, unknown>;
      const workerId = assertString(inp.workerId, 'workerId', 64);
      const state    = load();
      const worker   = state.workers[workerId];

      if (!worker) throw new Error(`Worker not found: ${workerId}`);

      return {
        workerId:     worker.id,
        type:         worker.type,
        status:       worker.status,
        progress:     worker.progress,
        error:        worker.error,
        dispatchedAt: worker.dispatchedAt,
        completedAt:  worker.completedAt,
        durationMs:   worker.durationMs,
      };
    },
    category: 'worker',
    tags: ['worker', 'status'],
  },

  // --------------------------------------------------------------------------
  // worker/cancel
  // --------------------------------------------------------------------------
  {
    name: 'worker/cancel',
    description: 'Cancel a queued or running worker.',
    inputSchema: {
      type: 'object',
      properties: {
        workerId: { type: 'string', description: 'Worker ID to cancel' },
      },
      required: ['workerId'],
    },
    handler: async (input) => {
      const inp      = input as Record<string, unknown>;
      const workerId = assertString(inp.workerId, 'workerId', 64);
      const state    = load();
      const worker   = state.workers[workerId];

      if (!worker) throw new Error(`Worker not found: ${workerId}`);
      if (['completed', 'failed', 'cancelled'].includes(worker.status)) {
        return { workerId, status: worker.status, message: `Worker already ${worker.status}` };
      }

      worker.status    = 'cancelled';
      worker.updatedAt = new Date().toISOString();
      save(state);

      return { workerId, type: worker.type, status: 'cancelled', cancelledAt: worker.updatedAt };
    },
    category: 'worker',
    tags: ['worker', 'cancel'],
  },

  // --------------------------------------------------------------------------
  // worker/triggers
  // --------------------------------------------------------------------------
  {
    name: 'worker/triggers',
    description: 'List all auto-trigger conditions — what events dispatch which workers automatically.',
    inputSchema: {
      type: 'object',
      properties: {
        workerType: {
          type: 'string',
          enum: VALID_WORKER_TYPES,
          description: 'Filter by worker type (optional)',
        },
      },
    },
    handler: async (input) => {
      const inp = input as Record<string, unknown>;
      let defs  = TRIGGER_DEFS;
      if (inp.workerType) defs = defs.filter(d => d.workerType === inp.workerType);

      return {
        triggers: defs,
        total:    defs.length,
        note: 'Triggers automatically fire in Phase 9 (Hooks + Workers daemon).',
      };
    },
    category: 'worker',
    tags: ['worker', 'triggers'],
    cacheable: true,
    cacheTTL: 30_000,
  },

  // --------------------------------------------------------------------------
  // worker/detect-triggers
  // --------------------------------------------------------------------------
  {
    name: 'worker/detect-triggers',
    description:
      'Check if any auto-trigger conditions are currently met and return which workers would fire. ' +
      'Pass an event type and context to simulate trigger detection.',
    inputSchema: {
      type: 'object',
      properties: {
        event: {
          type: 'string',
          enum: ['file_save', 'task_complete', 'session_end', 'manual'],
          description: 'Event type to check triggers for',
        },
        context: {
          type: 'object',
          description: 'Event context (e.g. { file: "src/auth.ts" } for file_save)',
        },
      },
      required: ['event'],
    },
    handler: async (input) => {
      const inp   = input as Record<string, unknown>;
      const event = assertString(inp.event, 'event', 64);

      const matches = TRIGGER_DEFS.filter(d => d.condition.startsWith(event));
      return {
        event,
        triggeredWorkers: matches.map(m => ({ workerType: m.workerType, condition: m.condition })),
        count: matches.length,
      };
    },
    category: 'worker',
    tags: ['worker', 'triggers'],
  },

  // --------------------------------------------------------------------------
  // worker/results
  // --------------------------------------------------------------------------
  {
    name: 'worker/results',
    description: 'Get the full results of a completed worker.',
    inputSchema: {
      type: 'object',
      properties: {
        workerId: { type: 'string', description: 'Worker ID' },
      },
      required: ['workerId'],
    },
    handler: async (input) => {
      const inp      = input as Record<string, unknown>;
      const workerId = assertString(inp.workerId, 'workerId', 64);
      const state    = load();
      const worker   = state.workers[workerId];

      if (!worker) throw new Error(`Worker not found: ${workerId}`);

      if (worker.status !== 'completed' && worker.status !== 'failed') {
        return { workerId, status: worker.status, result: null, message: `Worker is ${worker.status}` };
      }

      return {
        workerId,
        type:        worker.type,
        status:      worker.status,
        result:      worker.result,
        error:       worker.error,
        durationMs:  worker.durationMs,
        completedAt: worker.completedAt,
      };
    },
    category: 'worker',
    tags: ['worker', 'results'],
  },

  // --------------------------------------------------------------------------
  // worker/stats
  // --------------------------------------------------------------------------
  {
    name: 'worker/stats',
    description: 'Get aggregate worker statistics — totals, by type, success/failure rates.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    handler: async () => {
      const state        = load();
      const workers      = Object.values(state.workers);
      const daemonStatus = getHooksDaemon().getStatus();

      return {
        stats: state.stats,
        daemon: {
          running:            daemonStatus.running,
          registeredWorkers:  daemonStatus.registeredWorkers,
          scheduledWorkers:   daemonStatus.scheduledWorkers,
        },
        recent: workers
          .sort((a, b) => new Date(b.dispatchedAt).getTime() - new Date(a.dispatchedAt).getTime())
          .slice(0, 10)
          .map(w => ({ id: w.id, type: w.type, status: w.status, dispatchedAt: w.dispatchedAt })),
        total: workers.length,
      };
    },
    category: 'worker',
    tags: ['worker', 'stats'],
    cacheable: true,
    cacheTTL: 3_000,
  },
];
