/**
 * Buddy Agent Process — Child Process Wrapper
 *
 * Wraps a Node.js child_process.fork() instance.
 * Provides typed IPC: sendTask() → Promise<AgentResultPayload>.
 *
 * Lifecycle:
 *   new AgentProcess(config) → start() → sendTask() → terminate()
 *
 * Fork Setup:
 *   Uses tsx's ESM loader so the .ts runner script can be forked directly
 *   without a build step. Falls back to plain node when tsx is not found
 *   (e.g. compiled production builds where agent-runner.js exists).
 */

import { fork, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type {
  AgentConfig,
  AgentState,
  AgentStatus,
  AgentType,
  AgentMessage,
  AgentTaskPayload,
  AgentResultPayload,
  AgentErrorPayload,
  AgentStatusPayload,
} from './types.js';
import { getDefaultRole } from './types/index.js';

// ============================================================================
// Helpers
// ============================================================================

const __filename = fileURLToPath(import.meta.url);
const __dirname  = dirname(__filename);

/** Path to the agent runner script (TypeScript source). */
const RUNNER_TS = join(__dirname, 'agent-runner.ts');
/** Path to the agent runner script (compiled JS, used in prod). */
const RUNNER_JS = join(__dirname, 'agent-runner.js');

/**
 * Resolve tsx/esm import path for forking TypeScript files.
 * Returns ['--import', '/abs/path/to/tsx/esm'] or [] if tsx is not found.
 */
function resolveTsxExecArgv(): string[] {
  try {
    const require = createRequire(import.meta.url);
    const tsxEsm  = require.resolve('tsx/esm');
    // Node.js --import requires a file:// URL on Windows; a bare Win32 path
    // like 'd:\...\tsx\esm' is rejected as an unsupported URL scheme.
    const tsxUrl  = pathToFileURL(tsxEsm).href;
    return ['--import', tsxUrl];
  } catch {
    return [];
  }
}

function now(): string {
  return new Date().toISOString();
}

// ============================================================================
// Pending Task Map
// ============================================================================

interface PendingTask {
  resolve: (result: AgentResultPayload) => void;
  reject:  (err: Error) => void;
  taskId:  string;
  timer:   ReturnType<typeof setTimeout>;
}

// ============================================================================
// AgentProcess
// ============================================================================

/** Default timeout for a single task execution (90 seconds). */
const TASK_TIMEOUT_MS = 90_000;

export class AgentProcess extends EventEmitter {
  private proc:     ChildProcess | null = null;
  private state:    AgentState;
  readonly config:  AgentConfig;

  /** Map of pending taskId → resolve/reject for sendTask() promises. */
  private pending = new Map<string, PendingTask>();

  constructor(config: AgentConfig) {
    super();
    this.config = config;
    this.state  = {
      id:              config.id,
      type:            config.type,
      status:          'spawning',
      role:            config.role ?? getDefaultRole(config.type),
      currentTask:     undefined,
      namespace:       config.namespace,
      startedAt:       new Date(),
      lastActivityAt:  new Date(),
      completedTasks:  0,
      failedTasks:     0,
      totalTokensUsed: 0,
      pid:             undefined,
    };
  }

  // --------------------------------------------------------------------------
  // Lifecycle
  // --------------------------------------------------------------------------

  /**
   * Fork the agent runner child process.
   * Resolves when the child signals 'idle' (ready to receive tasks).
   * Rejects if the process exits before signalling ready.
   */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      // Prefer the compiled .js runner when it exists (production / Extension
      // Development Host running from dist/). Fall back to tsx + .ts only when
      // the .js is absent (raw source tree, no build step yet).
      const jsExists = existsSync(RUNNER_JS);
      const tsxArgv  = jsExists ? [] : resolveTsxExecArgv();
      const script   = jsExists ? RUNNER_JS : (tsxArgv.length > 0 ? RUNNER_TS : RUNNER_JS);

      this.proc = fork(
        script,
        [this.config.id, this.config.type, this.config.namespace ?? ''],
        {
          execArgv: tsxArgv,
          stdio:    ['inherit', 'inherit', 'inherit', 'ipc'],
          env:      { ...process.env },
        },
      );

      this.state.pid = this.proc.pid;

      let resolved = false;

      // IPC messages from child
      this.proc.on('message', (raw: unknown) => {
        const msg = raw as AgentMessage;
        if (!msg || typeof msg.type !== 'string') return;
        this.handleMessage(msg);

        // Resolve start() on first 'idle' status signal
        if (!resolved && msg.type === 'status') {
          const p = msg.payload as AgentStatusPayload;
          if (p.status === 'idle') {
            resolved = true;
            this.state.status = 'idle';
            resolve();
          }
        }
      });

      this.proc.on('error', (err: Error) => {
        if (!resolved) {
          resolved = true;
          reject(err);
        }
        this.state.status = 'error';
        this.emit('error', err);
      });

      this.proc.on('exit', (code: number | null) => {
        if (!resolved) {
          resolved = true;
          reject(new Error(`Agent process exited before ready (code ${code})`));
        }
        this.state.status = 'terminated';
        this.emit('exit', code);

        // Reject any pending tasks
        for (const [, pending] of this.pending) {
          clearTimeout(pending.timer);
          pending.reject(new Error(`Agent process exited (code ${code})`));
        }
        this.pending.clear();
      });
    });
  }

  /**
   * Send a task to the child process.
   * Returns a Promise that resolves with the AgentResultPayload when done.
   * Rejects on error or timeout (TASK_TIMEOUT_MS).
   */
  sendTask(payload: AgentTaskPayload): Promise<AgentResultPayload> {
    return new Promise((resolve, reject) => {
      if (!this.proc || this.state.status === 'terminated') {
        reject(new Error(`Agent ${this.config.id} is not running`));
        return;
      }

      const timer = setTimeout(() => {
        this.pending.delete(payload.taskId);
        this.state.status        = 'error';
        this.state.lastActivityAt = new Date();
        reject(new Error(`Agent task timed out after ${TASK_TIMEOUT_MS}ms`));
      }, TASK_TIMEOUT_MS);

      this.pending.set(payload.taskId, { resolve, reject, taskId: payload.taskId, timer });

      this.state.status        = 'busy';
      this.state.currentTask   = payload.description;
      this.state.lastActivityAt = new Date();

      const msg: AgentMessage = {
        type:      'task',
        agentId:   this.config.id,
        payload,
        timestamp: now(),
      };

      this.proc.send(msg);
    });
  }

  /**
   * Gracefully terminate the child process.
   */
  async terminate(): Promise<void> {
    if (!this.proc || this.state.status === 'terminated') return;

    const msg: AgentMessage = {
      type:      'terminate',
      agentId:   this.config.id,
      payload:   null,
      timestamp: now(),
    };

    this.proc.send(msg);

    // Give the child 2 s to exit cleanly, then SIGKILL
    await new Promise<void>(resolve => {
      const t = setTimeout(() => {
        this.proc?.kill('SIGKILL');
        resolve();
      }, 2_000);

      this.proc?.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });

    this.state.status        = 'terminated';
    this.state.lastActivityAt = new Date();
  }

  // --------------------------------------------------------------------------
  // Introspection
  // --------------------------------------------------------------------------

  getState(): AgentState {
    return { ...this.state };
  }

  isAlive(): boolean {
    return this.state.status !== 'terminated' && this.state.status !== 'error';
  }

  getPid(): number | undefined {
    return this.proc?.pid;
  }

  // --------------------------------------------------------------------------
  // Internal IPC handler
  // --------------------------------------------------------------------------

  private handleMessage(msg: AgentMessage): void {
    this.state.lastActivityAt = new Date();

    switch (msg.type) {
      case 'result': {
        const payload = msg.payload as AgentResultPayload;
        const pending = this.pending.get(payload.taskId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(payload.taskId);
        }

        this.state.completedTasks++;
        this.state.totalTokensUsed += payload.tokensUsed;
        this.state.currentTask      = undefined;
        this.state.status           = 'idle';

        pending?.resolve(payload);
        this.emit('result', payload);
        break;
      }

      case 'error': {
        const payload = msg.payload as AgentErrorPayload;
        const taskId  = payload.taskId;
        const pending = taskId ? this.pending.get(taskId) : undefined;
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(taskId!);
        }

        this.state.failedTasks++;
        this.state.currentTask = undefined;
        this.state.status      = 'idle'; // recoverable — agent still running

        const err = new Error(payload.message);
        if (pending) {
          // Error is delivered to the caller via the rejected promise;
          // do NOT also emit 'error' or Node.js will throw if there is no
          // listener (EventEmitter spec: unhandled 'error' = uncaught exception).
          pending.reject(err);
        } else {
          // No pending task — emit so interested listeners (e.g. AgentPool)
          // can log / handle, but only when there IS a listener.
          if (this.listenerCount('error') > 0) {
            this.emit('error', err);
          }
        }
        break;
      }

      case 'status': {
        const payload = msg.payload as AgentStatusPayload;
        this.state.status = payload.status;
        this.emit('status', payload.status);
        break;
      }
    }
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createAgentProcess(config: AgentConfig): AgentProcess {
  return new AgentProcess(config);
}
