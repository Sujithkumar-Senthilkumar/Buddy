/**
 * Buddy Hooks — Shared Types (Phase 9)
 *
 * Covers:
 *   HookEvent      — all triggerable event names
 *   Hook           — registered handler definition
 *   HookContext    — data passed into every hook handler
 *   HookResult     — what each hook returns
 *   WorkerType     — matches the types defined in src/tools/worker-tools.ts exactly
 *   WorkerConfig   — trigger rules for a worker
 *   WorkerContext  — data passed into every worker run()
 *   WorkerResult   — what workers return
 *   DaemonStatus   — status snapshot of the HooksDaemon
 *   HookStats      — aggregated hook execution metrics
 */

// ============================================================================
// Hook Events
// ============================================================================

/**
 * All events that hooks can subscribe to.
 *
 * VS Code Extension (Phase 14) fires these via the MCP hooks/* tools.
 * Internal subsystems (agents, swarm) also fire them directly.
 */
export type HookEvent =
  | 'pre-edit'         // before a file is written
  | 'post-edit'        // after a file is written
  | 'pre-command'      // before a terminal/VS Code command runs
  | 'post-command'     // after a command completes
  | 'file-save'        // VS Code document saved
  | 'file-create'      // new file created
  | 'file-delete'      // file deleted
  | 'session-start'    // Buddy session begins (MCP initialize / extension activate)
  | 'session-end'      // Buddy session ends (MCP shutdown / extension deactivate)
  | 'agent-spawn'      // an agent was spawned
  | 'agent-complete'   // an agent finished its task
  | 'task-create'      // a task was created
  | 'task-complete';   // a task completed (success or failure)

export const ALL_HOOK_EVENTS: HookEvent[] = [
  'pre-edit', 'post-edit', 'pre-command', 'post-command',
  'file-save', 'file-create', 'file-delete',
  'session-start', 'session-end',
  'agent-spawn', 'agent-complete',
  'task-create', 'task-complete',
];

// ============================================================================
// Hook Definition
// ============================================================================

export interface Hook {
  /** Unique identifier — used by enable/disable/unregister */
  id: string;
  /** Which event this hook subscribes to */
  event: HookEvent;
  /** Human-readable name */
  name: string;
  /** Shown in hooks/explain and hooks/list */
  description: string;
  /** The actual logic — must never throw; catch internally and return HookResult */
  handler: (context: HookContext) => Promise<HookResult>;
  /** Whether the hook is active */
  enabled: boolean;
  /**
   * Execution priority — lower number runs first.
   * All hooks fire in parallel after sorting, so priority mainly affects
   * which hook gets to inject context first in pre-* events.
   */
  priority: number;
  /** Optional tags for filtering (e.g. 'security', 'memory') */
  tags?: string[];
}

// ============================================================================
// Hook Context
// ============================================================================

/**
 * Data passed into every hook handler.
 * Only relevant fields will be populated depending on the event.
 */
export interface HookContext {
  /** The event that fired */
  event: HookEvent;
  /** Absolute or workspace-relative file path (pre/post-edit, file-save, etc.) */
  file?: string;
  /** Command string (pre/post-command) */
  command?: string;
  /** Agent ID (agent-spawn, agent-complete) */
  agentId?: string;
  /** Agent type (agent-spawn, agent-complete) */
  agentType?: string;
  /** Task ID (task-create, task-complete) */
  taskId?: string;
  /** Task verdict for task-complete (success | failure | partial) */
  taskVerdict?: 'success' | 'failure' | 'partial';
  /** Session ID */
  sessionId?: string;
  /** Arbitrary additional metadata */
  metadata?: Record<string, unknown>;
}

// ============================================================================
// Hook Result
// ============================================================================

export interface HookResult {
  /** The ID of the hook that produced this result */
  hookId: string;
  /** Whether the hook ran without errors */
  success: boolean;
  /** Any output the hook wants to surface (shown in hooks/metrics) */
  output?: unknown;
  /** Error message if success === false */
  error?: string;
  /** Wall-clock time in milliseconds */
  duration: number;
  /**
   * Optional context enrichment for pre-* events.
   * The MCP layer will merge this into the response for the caller.
   */
  additionalContext?: Record<string, unknown>;
}

// ============================================================================
// Hook Stats
// ============================================================================

export interface HookStats {
  totalRegistered: number;
  enabledCount: number;
  byEvent: Record<string, number>;
  totalFired: number;
  avgDurationMs: number;
  lastFiredAt?: string;
  errors: number;
}

// ============================================================================
// Worker Types
//
// IMPORTANT: these must exactly match WorkerType in src/tools/worker-tools.ts
// so that worker/dispatch calls map 1-to-1 to real worker implementations.
// ============================================================================

export type WorkerType =
  | 'audit'               // security audit — scan files for vulnerabilities
  | 'test-gap'            // find source files without test coverage
  | 'lint'                // static lint analysis
  | 'optimize'            // suggest code optimisations
  | 'doc-gen'             // generate/check JSDoc and README
  | 'dependency'          // check for outdated/vulnerable dependencies
  | 'coverage'            // analyse test coverage
  | 'perf-profile'        // performance profiling hints
  | 'dead-code'           // detect unreachable code
  | 'type-check'          // TypeScript type check
  | 'sona-learn'          // run SONA learning cycle
  | 'memory-consolidate'; // merge duplicate / expire stale memories

export const ALL_WORKER_TYPES: WorkerType[] = [
  'audit', 'test-gap', 'lint', 'optimize', 'doc-gen',
  'dependency', 'coverage', 'perf-profile', 'dead-code',
  'type-check', 'sona-learn', 'memory-consolidate',
];

// ============================================================================
// Worker Config
// ============================================================================

export type WorkerTrigger = 'manual' | 'scheduled' | 'event';

export interface WorkerConfig {
  type: WorkerType;
  /** How the worker is triggered */
  trigger: WorkerTrigger;
  /**
   * Interval in milliseconds for scheduled workers.
   * Only relevant when trigger === 'scheduled'.
   */
  intervalMs?: number;
  /**
   * Hook event that auto-triggers this worker.
   * Only relevant when trigger === 'event'.
   */
  event?: HookEvent;
  /**
   * Glob-style file pattern filter for event-triggered workers.
   * e.g. 'src/**\/*.ts' — only fires for TypeScript source files.
   */
  filePattern?: string;
  enabled: boolean;
  /** Human-readable description of what this worker does */
  description: string;
}

// ============================================================================
// Worker Context
// ============================================================================

export interface WorkerContext {
  /** Worker type (for logging) */
  type: WorkerType;
  /** The hook event that triggered this worker, if any */
  triggerEvent?: HookEvent;
  /** File that triggered this worker (event-based) */
  file?: string;
  /** Task ID context */
  taskId?: string;
  /** Session ID */
  sessionId?: string;
  /** Arbitrary metadata from the dispatch call */
  metadata?: Record<string, unknown>;
  /** Wall-clock time the worker was dispatched */
  dispatchedAt: Date;
}

// ============================================================================
// Worker Result
// ============================================================================

export interface WorkerResult {
  /** Worker type */
  type: WorkerType;
  /** Whether the worker completed without fatal errors */
  success: boolean;
  /** Summary message */
  summary: string;
  /** Structured output (findings, suggestions, etc.) */
  output?: unknown;
  /** Number of issues/items found */
  itemCount?: number;
  /** Error message if success === false */
  error?: string;
  /** Wall-clock time in milliseconds */
  duration: number;
  /** ISO timestamp */
  completedAt: string;
}

// ============================================================================
// Daemon Status
// ============================================================================

export interface DaemonStatus {
  running: boolean;
  startedAt?: string;
  registeredHooks: number;
  enabledHooks: number;
  registeredWorkers: WorkerType[];
  scheduledWorkers: WorkerType[];
  hookStats: HookStats;
}

// ============================================================================
// Worker Interface
// ============================================================================

/**
 * All worker implementations must satisfy this interface.
 * The HooksDaemon holds a Map<WorkerType, IWorker> and calls run() on dispatch.
 */
export interface IWorker {
  readonly type: WorkerType;
  run(context: WorkerContext): Promise<WorkerResult>;
}
