/**
 * Buddy Hooks — Public API (Phase 9)
 *
 * Single import point for all Phase 9 consumers:
 *   src/tools/hooks-tools.ts   — MCP hooks/* tools
 *   src/tools/worker-tools.ts  — MCP worker/* tools
 */

// Singleton accessor (primary entry point)
export { getHooksDaemon, resetHooksDaemon, createHooksDaemon } from './hooks-daemon.js';
export { HooksDaemon } from './hooks-daemon.js';

// Sub-components
export { HookRegistry, createHookRegistry } from './hook-registry.js';

// Built-in hook factories
export { createPreEditHook }     from './hooks/pre-edit.js';
export { createPostEditHook }    from './hooks/post-edit.js';
export { createPreCommandHook }  from './hooks/pre-command.js';
export { createPostCommandHook } from './hooks/post-command.js';

// Worker factories
export { AuditWorker,             createAuditWorker }             from './workers/audit-worker.js';
export { TestGapWorker,           createTestGapWorker }           from './workers/testgap-worker.js';
export { LintWorker,              createLintWorker }              from './workers/lint-worker.js';
export { OptimizeWorker,          createOptimizeWorker }          from './workers/optimize-worker.js';
export { DocGenWorker,            createDocGenWorker }            from './workers/docgen-worker.js';
export { SonaLearnWorker,         createSonaLearnWorker }         from './workers/sonalearn-worker.js';
export { MemoryConsolidateWorker, createMemoryConsolidateWorker } from './workers/memoryconsolidate-worker.js';
export { TypeCheckWorker,         createTypeCheckWorker }         from './workers/typecheck-worker.js';
export { CoverageWorker,          createCoverageWorker }          from './workers/coverage-worker.js';
export { DeadCodeWorker,          createDeadCodeWorker }          from './workers/deadcode-worker.js';
export { DependencyWorker,        createDependencyWorker }        from './workers/dependency-worker.js';
export { PerfProfileWorker,       createPerfProfileWorker }       from './workers/perfprofile-worker.js';

// Types
export type {
  HookEvent,
  Hook,
  HookContext,
  HookResult,
  HookStats,
  WorkerType,
  WorkerConfig,
  WorkerContext,
  WorkerResult,
  DaemonStatus,
  IWorker,
  WorkerTrigger,
} from './types.js';
