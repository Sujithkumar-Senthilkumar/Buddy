/**
 * Buddy Hooks — Hooks Daemon (Phase 9)
 *
 * Central orchestrator for the entire hooks + workers system.
 *
 * Responsibilities:
 *   - Hold the HookRegistry and register all 4 built-in hooks on start()
 *   - Hold a Map<WorkerType, IWorker> of all 12 workers
 *   - Schedule periodic workers (setInterval) on start()
 *   - Expose fireEvent() — called by MCP hooks/* tools
 *   - Expose dispatchWorker() — called by MCP worker/* tools
 *   - Expose getStatus() — for system/status
 *
 * Auto-trigger rules (mirrors worker-tools.ts TRIGGER_DEFS):
 *   post-edit  → audit (if security-sensitive file), test-gap (if source file)
 *   post-edit  → lint, type-check (all .ts/.js files)
 *   post-edit  → doc-gen (all source files)
 *   task-complete → sona-learn
 *   session-end   → memory-consolidate
 *
 * Scheduled workers:
 *   dependency  → every 24 h
 *   dead-code   → every 24 h
 *   optimize    → every 7 days
 *
 * Safety rules (from Ruflo hook-handler.cjs):
 *   - dispatchWorker() is always non-blocking — fire-and-forget in background
 *   - A worker error never propagates to the caller
 *   - All schedule timers are unref()d — they won't prevent process exit
 */

import { EventEmitter } from 'node:events';
import { HookRegistry, createHookRegistry } from './hook-registry.js';
import { createPreEditHook }    from './hooks/pre-edit.js';
import { createPostEditHook }   from './hooks/post-edit.js';
import { createPreCommandHook } from './hooks/pre-command.js';
import { createPostCommandHook } from './hooks/post-command.js';

import { AuditWorker,             createAuditWorker }             from './workers/audit-worker.js';
import { TestGapWorker,           createTestGapWorker }           from './workers/testgap-worker.js';
import { LintWorker,              createLintWorker }              from './workers/lint-worker.js';
import { OptimizeWorker,          createOptimizeWorker }          from './workers/optimize-worker.js';
import { DocGenWorker,            createDocGenWorker }            from './workers/docgen-worker.js';
import { SonaLearnWorker,         createSonaLearnWorker }         from './workers/sonalearn-worker.js';
import { MemoryConsolidateWorker, createMemoryConsolidateWorker } from './workers/memoryconsolidate-worker.js';
import { TypeCheckWorker,         createTypeCheckWorker }         from './workers/typecheck-worker.js';
import { CoverageWorker,          createCoverageWorker }          from './workers/coverage-worker.js';
import { DeadCodeWorker,          createDeadCodeWorker }          from './workers/deadcode-worker.js';
import { DependencyWorker,        createDependencyWorker }        from './workers/dependency-worker.js';
import { PerfProfileWorker,       createPerfProfileWorker }       from './workers/perfprofile-worker.js';

import type {
  HookEvent,
  HookContext,
  HookResult,
  HookStats,
  WorkerType,
  WorkerContext,
  WorkerResult,
  DaemonStatus,
  IWorker,
} from './types.js';

// ============================================================================
// Schedule intervals
// ============================================================================

const ONE_HOUR  =  60 * 60 * 1_000;
const ONE_DAY   =  24 * ONE_HOUR;
const ONE_WEEK  =   7 * ONE_DAY;

// Source file extensions that trigger code-quality workers
const SOURCE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx']);
const TEST_MARKER = /\.(test|spec)\.|__tests__/;

function isSourceFile(file: string): boolean {
  const ext = file.slice(file.lastIndexOf('.'));
  return SOURCE_EXTS.has(ext) && !TEST_MARKER.test(file);
}

const SECURITY_RE = /auth|secret|credential|password|token|\.env|config\.(prod|production)|jwt|oauth|crypto/i;
function isSecuritySensitive(file: string): boolean {
  return SECURITY_RE.test(file);
}

// ============================================================================
// HooksDaemon
// ============================================================================

export class HooksDaemon extends EventEmitter {
  private readonly registry: HookRegistry;
  private readonly workers: Map<WorkerType, IWorker>;
  private readonly timers: ReturnType<typeof setInterval>[] = [];

  private _running = false;
  private _startedAt: string | undefined;

  constructor(registry: HookRegistry, workers: Map<WorkerType, IWorker>) {
    super();
    this.registry = registry;
    this.workers  = workers;
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  start(): void {
    if (this._running) return;
    this._running   = true;
    this._startedAt = new Date().toISOString();

    this._registerBuiltInHooks();
    this._scheduleWorkers();

    this.emit('started');
  }

  stop(): void {
    if (!this._running) return;
    this._running = false;

    for (const t of this.timers) clearInterval(t);
    this.timers.length = 0;

    this.emit('stopped');
  }

  // ── Public API ────────────────────────────────────────────────────────────

  /**
   * Fire all enabled hooks for an event.
   * Called by MCP hooks/* tool handlers.
   * Always resolves — never rejects.
   */
  async fireEvent(event: HookEvent, context: HookContext): Promise<HookResult[]> {
    const results = await this.registry.fire(event, context);

    // Auto-dispatch workers based on event + file type
    this._autoDispatch(event, context);

    return results;
  }

  /**
   * Manually dispatch a worker.
   * Called by MCP worker/dispatch handler.
   * Non-blocking — runs the worker in the background.
   * Returns a WorkerResult promise but the caller typically ignores it.
   */
  dispatchWorker(type: WorkerType, context?: Partial<WorkerContext>): Promise<WorkerResult> {
    const worker = this.workers.get(type);
    if (!worker) {
      const result: WorkerResult = {
        type,
        success: false,
        summary: `Unknown worker type: ${type}`,
        error: `Worker '${type}' is not registered`,
        duration: 0,
        completedAt: new Date().toISOString(),
      };
      return Promise.resolve(result);
    }

    const ctx: WorkerContext = {
      type,
      dispatchedAt: new Date(),
      ...context,
    };

    // Fire-and-forget — non-blocking
    const promise = worker.run(ctx).catch(err => {
      const result: WorkerResult = {
        type,
        success: false,
        summary: `Worker '${type}' threw unexpectedly`,
        error: err instanceof Error ? err.message : String(err),
        duration: 0,
        completedAt: new Date().toISOString(),
      };
      this.emit('worker:error', { type, error: err });
      return result;
    });

    promise.then(r => this.emit('worker:complete', r));
    return promise;
  }

  getStatus(): DaemonStatus {
    const stats = this.registry.getStats();
    const scheduled = this._scheduledTypes();

    return {
      running: this._running,
      startedAt: this._startedAt,
      registeredHooks: stats.totalRegistered,
      enabledHooks: stats.enabledCount,
      registeredWorkers: [...this.workers.keys()],
      scheduledWorkers: scheduled,
      hookStats: stats,
    };
  }

  getRegistry(): HookRegistry {
    return this.registry;
  }

  getHookStats(): HookStats {
    return this.registry.getStats();
  }

  // ── Private: built-in hook registration ───────────────────────────────────

  private _registerBuiltInHooks(): void {
    this.registry.register(createPreEditHook());
    this.registry.register(createPostEditHook());
    this.registry.register(createPreCommandHook());
    this.registry.register(createPostCommandHook());
  }

  // ── Private: scheduled workers ────────────────────────────────────────────

  private _scheduleWorkers(): void {
    this._schedule('dependency', ONE_DAY);
    this._schedule('dead-code',  ONE_DAY);
    this._schedule('optimize',   ONE_WEEK);
  }

  private _schedule(type: WorkerType, intervalMs: number): void {
    const timer = setInterval(() => {
      this.dispatchWorker(type, { triggerEvent: undefined }).catch(() => {/* ignore */});
    }, intervalMs);
    // unref() so the timer won't keep the process alive
    if (typeof timer.unref === 'function') timer.unref();
    this.timers.push(timer);
  }

  private _scheduledTypes(): WorkerType[] {
    // mirrors _scheduleWorkers()
    return ['dependency', 'dead-code', 'optimize'];
  }

  // ── Private: auto-dispatch ────────────────────────────────────────────────

  /**
   * After firing a hook event, check whether any workers should be
   * auto-triggered based on the event + context.
   *
   * Mirrors worker-tools.ts TRIGGER_DEFS but runs against the real workers.
   * Non-blocking — all dispatches are fire-and-forget.
   */
  private _autoDispatch(event: HookEvent, context: HookContext): void {
    const file = context.file;

    switch (event) {
      case 'post-edit':
      case 'file-save':
        if (file && isSourceFile(file)) {
          // Code quality
          this.dispatchWorker('lint',       { triggerEvent: event, file });
          this.dispatchWorker('type-check', { triggerEvent: event, file });
          this.dispatchWorker('test-gap',   { triggerEvent: event, file });
          this.dispatchWorker('doc-gen',    { triggerEvent: event, file });

          // Security if sensitive file
          if (isSecuritySensitive(file)) {
            this.dispatchWorker('audit', { triggerEvent: event, file });
          }
        }
        break;

      case 'task-complete':
        // Always run SONA learning after a task
        this.dispatchWorker('sona-learn', { triggerEvent: event, taskId: context.taskId });
        // If it was a test task, check coverage
        if (context.metadata?.['taskType'] === 'test') {
          this.dispatchWorker('coverage', { triggerEvent: event });
        }
        break;

      case 'session-end':
        this.dispatchWorker('memory-consolidate', { triggerEvent: event, sessionId: context.sessionId });
        this.dispatchWorker('sona-learn',          { triggerEvent: event });
        break;

      default:
        break;
    }
  }
}

// ============================================================================
// Factory / Singleton
// ============================================================================

let _instance: HooksDaemon | null = null;

function buildWorkerMap(): Map<WorkerType, IWorker> {
  return new Map<WorkerType, IWorker>([
    ['audit',             createAuditWorker()],
    ['test-gap',          createTestGapWorker()],
    ['lint',              createLintWorker()],
    ['optimize',          createOptimizeWorker()],
    ['doc-gen',           createDocGenWorker()],
    ['sona-learn',        createSonaLearnWorker()],
    ['memory-consolidate',createMemoryConsolidateWorker()],
    ['type-check',        createTypeCheckWorker()],
    ['coverage',          createCoverageWorker()],
    ['dead-code',         createDeadCodeWorker()],
    ['dependency',        createDependencyWorker()],
    ['perf-profile',      createPerfProfileWorker()],
  ]);
}

export function createHooksDaemon(): HooksDaemon {
  const registry = createHookRegistry();
  const workers  = buildWorkerMap();
  return new HooksDaemon(registry, workers);
}

/**
 * Get (or lazily create + start) the singleton HooksDaemon.
 * The daemon is started on first access.
 */
export function getHooksDaemon(): HooksDaemon {
  if (!_instance) {
    _instance = createHooksDaemon();
    _instance.start();
  }
  return _instance;
}

/** Reset the singleton — testing only. */
export function resetHooksDaemon(): void {
  if (_instance) {
    _instance.stop();
    _instance = null;
  }
}
