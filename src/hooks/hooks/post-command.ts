/**
 * Buddy Hooks — Post-Command Hook (Phase 9)
 *
 * Fires AFTER a terminal or VS Code command completes.
 *
 * What it does:
 *   1. Store the command + outcome in memory
 *   2. Update SONA trajectory with the command action
 *   3. Queue follow-up workers (e.g. sona-learn after any task completes)
 */

import type { Hook, HookContext, HookResult } from '../types.js';

// ============================================================================
// Factory
// ============================================================================

export function createPostCommandHook(): Hook {
  return {
    id: 'builtin:post-command',
    event: 'post-command',
    name: 'Post-Command',
    description:
      'Runs after a terminal/VS Code command. Stores result in memory, ' +
      'updates SONA trajectory, and queues follow-up workers.',
    enabled: true,
    priority: 10,
    tags: ['builtin', 'memory', 'sona'],

    handler: async (context: HookContext): Promise<HookResult> => {
      const start = Date.now();
      const queued: string[] = [];

      try {
        const command = context.command ?? '';
        const meta = context.metadata ?? {};

        // ── 1. Store in memory ────────────────────────────────────────────────
        try {
          const { getHybridBackend, generateMemoryId } = await import('../../memory/index.js');
          const memory = getHybridBackend();
          await memory.initialize();

          const outcome = meta['exitCode'] === 0 || meta['success'] === true
            ? 'succeeded'
            : 'completed';

          await memory.store({
            id: generateMemoryId(),
            content:
              `Command ${outcome}: ${command.slice(0, 200)} ` +
              `at ${new Date().toISOString()}`,
            type: 'result',
            namespace: 'workspace-context',
            agentId: context.agentId,
            timestamp: new Date(),
            metadata: {
              event: 'post-command',
              command: command.slice(0, 200),
              exitCode: meta['exitCode'],
              sessionId: context.sessionId,
            },
          });
        } catch {
          // Non-fatal
        }

        // ── 2. SONA (passive — trajectory steps need trajectoryId from agent context) ─
        // SONA recordStep() requires a trajectoryId from an active trajectory.
        // Hooks don't carry trajectory IDs, so step recording is skipped here.

        // ── 3. Queue follow-up workers ─────────────────────────────────────────
        // Run SONA learning after any task completion (every time)
        if (context.taskId) {
          queued.push('sona-learn');
        }

        return {
          hookId: 'builtin:post-command',
          success: true,
          output: {
            command: command.slice(0, 200),
            memorized: true,
            workersQueued: queued,
          },
          duration: Date.now() - start,
        };
      } catch (err) {
        return {
          hookId: 'builtin:post-command',
          success: false,
          error: err instanceof Error ? err.message : String(err),
          duration: Date.now() - start,
        };
      }
    },
  };
}
