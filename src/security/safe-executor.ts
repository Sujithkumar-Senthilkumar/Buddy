/**
 * Buddy Security — Safe Executor (Phase 10)
 *
 * Wraps Node.js child_process to run shell commands safely:
 *   - Whitelist: only pre-approved executables can run
 *   - execFile (not exec): no shell interpretation — prevents injection
 *   - Argument sanitization: strips shell metacharacters from each arg
 *   - Enforced timeout: process killed after deadline
 *   - Loader-hijack env protection: blocks LD_PRELOAD, NODE_OPTIONS, etc.
 *     (matches Ruflo audit_1776853149979 / ADR-095 denylist)
 *
 * Used in:
 *   - src/hooks/workers/ — audit, lint, typecheck, coverage, dependency workers
 *   - src/security/cve-remediation.ts — npm audit wrapper
 *   - Any Buddy subsystem that needs to spawn a system process
 *
 * Zero external dependencies — uses Node.js built-in child_process.
 */

import { execFile, type ExecFileOptions } from 'node:child_process';
import { promisify } from 'node:util';
import type { ExecOptions, ExecResult } from './types.js';

const execFileAsync = promisify(execFile);

// ============================================================================
// Constants
// ============================================================================

/**
 * Default command allowlist — only tools Buddy legitimately needs.
 * Extend via the constructor `allowedCommands` parameter.
 */
export const DEFAULT_ALLOWED_COMMANDS: readonly string[] = [
  'node', 'npx', 'npm', 'pnpm',
  'git',
  'tsc', 'tsx', 'tsup',
  'vitest',
  'ls', 'dir', 'cat', 'type', 'echo',
] as const;

/**
 * Environment variables that enable loader/runtime hijacking.
 * These are ALWAYS stripped from the child process environment.
 * Based on Ruflo ADR-095 / audit_1776853149979 denylist.
 */
const BLOCKED_ENV_VARS: readonly string[] = [
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FALLBACK_LIBRARY_PATH',
  'DYLD_FORCE_FLAT_NAMESPACE',
  'NODE_OPTIONS',
  'NODE_PATH',
] as const;

/** Shell metacharacters that must not appear in individual arguments. */
const SHELL_METACHAR_RE = /[;&|`$<>(){}[\]\\!]/g;

const DEFAULT_TIMEOUT    = 30_000;       // 30 seconds
const DEFAULT_MAX_BUFFER = 10 * 1024 * 1024; // 10 MB

// ============================================================================
// SafeExecutor
// ============================================================================

export class SafeExecutor {
  private readonly allowedCommands: Set<string>;
  private readonly stats = { total: 0, blocked: 0 };

  /**
   * @param allowedCommands Additional commands to permit beyond DEFAULT_ALLOWED_COMMANDS.
   */
  constructor(allowedCommands: string[] = []) {
    this.allowedCommands = new Set([...DEFAULT_ALLOWED_COMMANDS, ...allowedCommands]);
  }

  /**
   * Execute a command safely.
   *
   * @param command  The executable name (e.g. 'git', 'npm') — no shell expansion
   * @param args     Arguments as a separate array — NEVER shell-concatenated
   * @param options  Optional cwd / timeout / maxBuffer / env overrides
   * @returns        ExecResult (never throws — errors are captured in stderr/exitCode)
   *
   * @throws Error if the command is not in the allowlist
   */
  async execute(
    command: string,
    args: string[],
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    this.stats.total++;

    if (!this.isAllowed(command)) {
      this.stats.blocked++;
      throw new Error(
        `Command "${command}" is not in the allowed commands list. ` +
        `Allowed: [${[...this.allowedCommands].sort().join(', ')}]`,
      );
    }

    const sanitizedArgs = this.sanitizeArgs(args);
    const safeEnv       = this.buildSafeEnv(options.env);

    const execOptions: ExecFileOptions = {
      cwd:       options.cwd ?? process.cwd(),
      timeout:   options.timeout   ?? DEFAULT_TIMEOUT,
      maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
      env:       safeEnv,
      shell:     false, // CRITICAL: must never use shell — prevents injection
    };

    try {
      const { stdout, stderr } = await execFileAsync(command, sanitizedArgs, execOptions);
      return {
        stdout:   String(stdout),
        stderr:   String(stderr),
        exitCode: 0,
        timedOut: false,
      };
    } catch (err: unknown) {
      const e = err as NodeJS.ErrnoException & {
        killed?: boolean;
        signal?: string;
        stdout?: string | Buffer;
        stderr?: string | Buffer;
        code?: string | number;
      };

      const timedOut = e.killed === true || e.signal === 'SIGTERM' || e.signal === 'SIGKILL';

      return {
        stdout:   String(e.stdout ?? ''),
        stderr:   String(e.stderr ?? e.message ?? ''),
        exitCode: typeof e.code === 'number' ? e.code : 1,
        timedOut,
      };
    }
  }

  /**
   * Returns true if the command basename is in the allowlist.
   * Handles both bare names ('git') and absolute paths ('/usr/bin/git').
   */
  isAllowed(command: string): boolean {
    if (this.allowedCommands.has(command)) return true;
    // Match on the basename alone (last segment of a path)
    const base = command.split(/[/\\]/).pop() ?? command;
    return this.allowedCommands.has(base);
  }

  /**
   * Strip shell metacharacters from every argument string.
   * Throws if an argument is not a string.
   */
  sanitizeArgs(args: string[]): string[] {
    return args.map((arg, i) => {
      if (typeof arg !== 'string') {
        throw new Error(`Argument at index ${i} must be a string, got ${typeof arg}`);
      }
      return arg.replace(SHELL_METACHAR_RE, '');
    });
  }

  /** Return a copy of the current allowlist. */
  getAllowedCommands(): string[] {
    return [...this.allowedCommands].sort();
  }

  getStats(): { total: number; blocked: number } {
    return { ...this.stats };
  }

  // ----------------------------------------------------------------------------
  // Private
  // ----------------------------------------------------------------------------

  /**
   * Build a child-process environment with all loader-hijack vars removed.
   * Extra env overrides are applied after filtering.
   */
  private buildSafeEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };

    for (const key of BLOCKED_ENV_VARS) {
      delete env[key];
    }

    if (extra) {
      for (const [key, value] of Object.entries(extra)) {
        if (!(BLOCKED_ENV_VARS as readonly string[]).includes(key)) {
          env[key] = value;
        }
      }
    }

    return env;
  }
}

// ============================================================================
// Singleton
// ============================================================================

let _instance: SafeExecutor | null = null;

/**
 * Return the shared SafeExecutor singleton.
 * Pass allowedCommands only on first call — ignored on subsequent calls.
 */
export function getSafeExecutor(allowedCommands?: string[]): SafeExecutor {
  if (!_instance) _instance = new SafeExecutor(allowedCommands);
  return _instance;
}

/** Create a new independent SafeExecutor instance. */
export function createSafeExecutor(allowedCommands: string[] = []): SafeExecutor {
  return new SafeExecutor(allowedCommands);
}

/** Reset the singleton (testing only). */
export function resetSafeExecutor(): void {
  _instance = null;
}
