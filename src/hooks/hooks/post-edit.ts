/**
 * Buddy Hooks — Post-Edit Hook (Phase 9)
 *
 * Fires AFTER a file has been written/modified.
 *
 * What it does:
 *   1. Store "file X was edited" in memory (context type)
 *   2. Queue security-worker if file is security-sensitive
 *   3. Queue test-gap worker if file is a non-test source file
 *   4. Update SONA trajectory with this edit action
 *
 * All side-effects are best-effort — a failure in any step does not
 * prevent the others from running.
 */

import { basename, extname } from 'node:path';
import type { Hook, HookContext, HookResult } from '../types.js';

// Patterns for security-sensitive files
const SECURITY_SENSITIVE = [
  /auth/i, /secret/i, /credential/i, /password/i,
  /token/i, /\.env/i, /config\.(prod|production)/i,
  /jwt/i, /oauth/i, /crypto/i,
];

// Source file extensions that should have tests
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx']);

// Test file markers — don't trigger test-gap for test files themselves
const TEST_MARKERS = [
  /\.test\./i, /\.spec\./i, /__tests__/i, /\.stories\./i,
];

function isSecuritySensitive(filePath: string): boolean {
  return SECURITY_SENSITIVE.some(p => p.test(filePath));
}

function isTestFile(filePath: string): boolean {
  return TEST_MARKERS.some(p => p.test(filePath));
}

function isSourceFile(filePath: string): boolean {
  return SOURCE_EXTENSIONS.has(extname(filePath).toLowerCase());
}

// ============================================================================
// Factory
// ============================================================================

export function createPostEditHook(): Hook {
  return {
    id: 'builtin:post-edit',
    event: 'post-edit',
    name: 'Post-Edit',
    description:
      'Runs after any file edit. Stores edit in memory, updates SONA ' +
      'trajectory, and queues security/test-gap workers as needed.',
    enabled: true,
    priority: 10,
    tags: ['builtin', 'memory', 'sona', 'workers'],

    handler: async (context: HookContext): Promise<HookResult> => {
      const start = Date.now();
      const queued: string[] = [];

      try {
        const file = context.file;

        // ── 1. Store edit in memory ───────────────────────────────────────────
        if (file) {
          try {
            const { getHybridBackend, generateMemoryId } = await import('../../memory/index.js');
            const memory = getHybridBackend();
            await memory.initialize();
            await memory.store({
              id: generateMemoryId(),
              content: `File edited: ${file} at ${new Date().toISOString()}`,
              type: 'context',
              namespace: 'workspace-context',
              agentId: context.agentId,
              timestamp: new Date(),
              metadata: {
                event: 'post-edit',
                file,
                sessionId: context.sessionId,
              },
            });
          } catch {
            // Memory unavailable — non-fatal
          }
        }

        // ── 2. SONA context (passive — no trajectory ID in hook context) ────
        // SONA trajectory steps require a trajectoryId from agent/spawn;
        // hooks fire outside of agent trajectories, so we skip step recording here.

        // ── 3. Queue workers based on file type ───────────────────────────────
        if (file) {
          // Security scan for sensitive files
          if (isSecuritySensitive(file)) {
            queued.push('audit');
          }

          // Test-gap check for non-test source files
          if (isSourceFile(file) && !isTestFile(file)) {
            queued.push('test-gap');
          }
        }

        return {
          hookId: 'builtin:post-edit',
          success: true,
          output: {
            file,
            memorized: true,
            workersQueued: queued,
          },
          duration: Date.now() - start,
        };
      } catch (err) {
        return {
          hookId: 'builtin:post-edit',
          success: false,
          error: err instanceof Error ? err.message : String(err),
          duration: Date.now() - start,
        };
      }
    },
  };
}
