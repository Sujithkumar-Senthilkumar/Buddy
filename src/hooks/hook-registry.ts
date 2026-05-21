/**
 * Buddy Hooks — Hook Registry (Phase 9)
 *
 * Manages all registered Hook instances.
 *
 * Responsibilities:
 *   register / unregister / enable / disable hooks
 *   fire(event, context) — runs all enabled hooks for the event in parallel,
 *                          sorted by priority (ascending), with per-hook timeout
 *
 * Safety rules (mirroring Ruflo's hook-handler.cjs lessons):
 *   - Each hook has a 5 s timeout — a slow hook never hangs the system
 *   - A thrown error inside a hook is caught and returned as HookResult { success: false }
 *   - A failed hook never blocks other hooks for the same event
 *   - fire() ALWAYS resolves — it never rejects
 */

import { EventEmitter } from 'node:events';
import type {
  HookEvent,
  Hook,
  HookContext,
  HookResult,
  HookStats,
} from './types.js';

// Per-hook execution timeout in milliseconds
const HOOK_TIMEOUT_MS = 5_000;

// ============================================================================
// HookRegistry
// ============================================================================

export class HookRegistry extends EventEmitter {
  /** event → hooks sorted by priority */
  private readonly hooks = new Map<HookEvent, Hook[]>();

  /** id → Hook for fast lookup */
  private readonly index = new Map<string, Hook>();

  // Running stats
  private totalFired = 0;
  private totalErrors = 0;
  private totalDurationMs = 0;
  private lastFiredAt: string | undefined;

  // ── Registration ──────────────────────────────────────────────────────────

  register(hook: Hook): void {
    if (this.index.has(hook.id)) {
      throw new Error(`Hook '${hook.id}' is already registered`);
    }
    this.index.set(hook.id, hook);

    const bucket = this.hooks.get(hook.event) ?? [];
    bucket.push(hook);
    // Keep sorted by priority ascending (lower = runs conceptually "first")
    bucket.sort((a, b) => a.priority - b.priority);
    this.hooks.set(hook.event, bucket);

    this.emit('registered', hook);
  }

  unregister(hookId: string): boolean {
    const hook = this.index.get(hookId);
    if (!hook) return false;

    this.index.delete(hookId);
    const bucket = this.hooks.get(hook.event);
    if (bucket) {
      const idx = bucket.findIndex(h => h.id === hookId);
      if (idx !== -1) bucket.splice(idx, 1);
      if (bucket.length === 0) this.hooks.delete(hook.event);
    }

    this.emit('unregistered', hookId);
    return true;
  }

  enable(hookId: string): boolean {
    const hook = this.index.get(hookId);
    if (!hook) return false;
    hook.enabled = true;
    return true;
  }

  disable(hookId: string): boolean {
    const hook = this.index.get(hookId);
    if (!hook) return false;
    hook.enabled = false;
    return true;
  }

  // ── Querying ──────────────────────────────────────────────────────────────

  get(hookId: string): Hook | undefined {
    return this.index.get(hookId);
  }

  list(event?: HookEvent): Hook[] {
    if (event) {
      return [...(this.hooks.get(event) ?? [])];
    }
    return [...this.index.values()];
  }

  // ── Firing ────────────────────────────────────────────────────────────────

  /**
   * Fire all enabled hooks registered for `event`.
   *
   * Execution model:
   *   1. Collect enabled hooks for event, already sorted by priority.
   *   2. Run ALL of them concurrently using Promise.allSettled.
   *   3. Each hook is individually wrapped in a per-hook timeout.
   *   4. Return array of HookResult — one per hook that ran.
   *
   * This never rejects.
   */
  async fire(event: HookEvent, context: HookContext): Promise<HookResult[]> {
    const bucket = (this.hooks.get(event) ?? []).filter(h => h.enabled);
    if (bucket.length === 0) return [];

    const settled = await Promise.allSettled(
      bucket.map(hook => this._runWithTimeout(hook, context)),
    );

    const results: HookResult[] = settled.map((s, i) => {
      if (s.status === 'fulfilled') return s.value;
      // Promise.allSettled shouldn't reject since _runWithTimeout catches all,
      // but handle it defensively.
      return {
        hookId: bucket[i].id,
        success: false,
        error: String((s as PromiseRejectedResult).reason),
        duration: 0,
      };
    });

    // Update stats
    const now = new Date().toISOString();
    this.lastFiredAt = now;
    this.totalFired += results.length;
    for (const r of results) {
      if (!r.success) this.totalErrors++;
      this.totalDurationMs += r.duration;
    }

    this.emit('fired', { event, context, results });
    return results;
  }

  // ── Stats ─────────────────────────────────────────────────────────────────

  getStats(): HookStats {
    const byEvent: Record<string, number> = {};
    for (const [evt, hooks] of this.hooks.entries()) {
      byEvent[evt] = hooks.length;
    }

    const enabled = [...this.index.values()].filter(h => h.enabled).length;

    return {
      totalRegistered: this.index.size,
      enabledCount: enabled,
      byEvent,
      totalFired: this.totalFired,
      avgDurationMs:
        this.totalFired > 0 ? Math.round(this.totalDurationMs / this.totalFired) : 0,
      lastFiredAt: this.lastFiredAt,
      errors: this.totalErrors,
    };
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private async _runWithTimeout(hook: Hook, context: HookContext): Promise<HookResult> {
    const start = Date.now();

    const timeoutPromise = new Promise<HookResult>(resolve =>
      setTimeout(() => {
        resolve({
          hookId: hook.id,
          success: false,
          error: `Hook '${hook.id}' timed out after ${HOOK_TIMEOUT_MS}ms`,
          duration: HOOK_TIMEOUT_MS,
        });
      }, HOOK_TIMEOUT_MS),
    );

    const runPromise = (async (): Promise<HookResult> => {
      try {
        const result = await hook.handler(context);
        return { ...result, duration: Date.now() - start };
      } catch (err) {
        return {
          hookId: hook.id,
          success: false,
          error: err instanceof Error ? err.message : String(err),
          duration: Date.now() - start,
        };
      }
    })();

    return Promise.race([runPromise, timeoutPromise]);
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createHookRegistry(): HookRegistry {
  return new HookRegistry();
}
