/**
 * Buddy Hooks — Pre-Edit Hook (Phase 9)
 *
 * Fires BEFORE a file is written/modified.
 *
 * What it does:
 *   1. Protected-file check — warn if editing auth/secret/credential files
 *   2. Load relevant memories for the file from HybridBackend
 *   3. Inject SONA context hint (patterns relevant to the file)
 *
 * Returns additionalContext so the MCP caller can surface it to the user.
 * Never blocks the edit — always returns success: true even if internal
 * operations fail (best-effort enrichment).
 */

import { existsSync } from 'node:fs';
import { basename, extname } from 'node:path';
import type { Hook, HookContext, HookResult } from '../types.js';

// Regex patterns for security-sensitive filenames
const PROTECTED_PATTERNS = [
  /auth/i,
  /secret/i,
  /credential/i,
  /password/i,
  /token/i,
  /private/i,
  /\.env$/i,
  /config\.(prod|production)/i,
  /ssl/i,
  /cert/i,
  /key\.(ts|js|json)$/i,
];

function isProtectedFile(filePath: string): boolean {
  const name = basename(filePath);
  return PROTECTED_PATTERNS.some(p => p.test(name) || p.test(filePath));
}

// ============================================================================
// Factory
// ============================================================================

export function createPreEditHook(): Hook {
  return {
    id: 'builtin:pre-edit',
    event: 'pre-edit',
    name: 'Pre-Edit',
    description:
      'Runs before any file edit. Checks for protected files, loads relevant ' +
      'memory context, and injects SONA pattern hints.',
    enabled: true,
    priority: 10,
    tags: ['builtin', 'memory', 'security'],

    handler: async (context: HookContext): Promise<HookResult> => {
      const start = Date.now();
      const additionalContext: Record<string, unknown> = {};
      const warnings: string[] = [];

      try {
        const file = context.file;

        // ── 1. Protected-file check ─────────────────────────────────────────
        if (file && isProtectedFile(file)) {
          warnings.push(
            `⚠️  Security-sensitive file detected: ${basename(file)}. ` +
            'Ensure no secrets or credentials are hardcoded.',
          );
          additionalContext['securityWarning'] = true;
          additionalContext['protectedFile'] = file;
        }

        // ── 2. Load relevant memories ────────────────────────────────────────
        if (file) {
          try {
            const { getHybridBackend } = await import('../../memory/index.js');
            const memory = getHybridBackend();
            await memory.initialize();

            // Search for memories related to this file
            const fileName = basename(file, extname(file));
            const results = await memory.hybridSearch(
              `file ${fileName} context decisions`,
              { k: 3, minSimilarity: 0.6 },
            );

            if (results.length > 0) {
              additionalContext['relevantMemories'] = results.map(r => ({
                id: r.id,
                content: r.content,
                type: r.type,
                similarity: r.similarity,
              }));
            }
          } catch {
            // Memory not available yet — non-fatal
          }
        }

        // ── 3. SONA context hint ─────────────────────────────────────────────
        if (file) {
          try {
            const { getSonaManager } = await import('../../intelligence/index.js');
            const sona = getSonaManager();
            const fileName = basename(file, extname(file));
            // getContext returns a formatted string of past patterns
            const contextHint = await sona.getContext(`edit ${fileName}`, 2);
            if (contextHint.trim().length > 0) {
              additionalContext['sonaContextHint'] = contextHint;
            }
          } catch {
            // SONA not available — non-fatal
          }
        }

        return {
          hookId: 'builtin:pre-edit',
          success: true,
          output: { warnings, file: context.file },
          additionalContext,
          duration: Date.now() - start,
        };
      } catch (err) {
        return {
          hookId: 'builtin:pre-edit',
          success: false,
          error: err instanceof Error ? err.message : String(err),
          duration: Date.now() - start,
        };
      }
    },
  };
}
