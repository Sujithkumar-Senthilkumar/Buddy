/**
 * Buddy Workers — Type Check Worker (Phase 9)
 *
 * Type: 'type-check'
 * Trigger: file-save on .ts files
 *
 * Runs `npx tsc --noEmit` if a tsconfig.json exists in the workspace.
 * Parses the compiler output and stores errors in memory.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import type { IWorker, WorkerContext, WorkerResult } from '../types.js';

interface TsError {
  file: string;
  line: number;
  col: number;
  code: string;
  message: string;
}

function parseTscOutput(output: string): TsError[] {
  const errors: TsError[] = [];
  // Pattern: "src/foo.ts(12,5): error TS2345: message"
  const re = /^(.+?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.+)$/gm;
  for (const m of output.matchAll(re)) {
    errors.push({
      file: m[1],
      line: parseInt(m[2], 10),
      col: parseInt(m[3], 10),
      code: m[4],
      message: m[5],
    });
  }
  return errors;
}

// ============================================================================
// Worker
// ============================================================================

export class TypeCheckWorker implements IWorker {
  readonly type = 'type-check' as const;

  async run(_context: WorkerContext): Promise<WorkerResult> {
    const start = Date.now();

    try {
      const tsconfig = join(process.cwd(), 'tsconfig.json');
      if (!existsSync(tsconfig)) {
        return {
          type: 'type-check',
          success: true,
          summary: 'No tsconfig.json found — type-check skipped',
          itemCount: 0,
          duration: Date.now() - start,
          completedAt: new Date().toISOString(),
        };
      }

      let rawOutput = '';
      try {
        execSync('npx tsc --noEmit', {
          encoding: 'utf-8',
          timeout: 60_000,
          stdio: ['pipe', 'pipe', 'pipe'],
          cwd: process.cwd(),
        });
      } catch (e: unknown) {
        // tsc exits with non-zero when there are errors
        rawOutput = (e as { stdout?: string; stderr?: string }).stdout ?? '';
      }

      const errors = parseTscOutput(rawOutput);

      if (errors.length > 0) {
        try {
          const { getHybridBackend, generateMemoryId } = await import('../../memory/index.js');
          const memory = getHybridBackend();
          await memory.initialize();
          await memory.store({
            id: generateMemoryId(),
            content:
              `TypeScript type errors: ${errors.length} error(s). ` +
              errors.slice(0, 3).map(e => `${e.file}:${e.line} ${e.code}: ${e.message.slice(0, 60)}`).join(' | '),
            type: 'error',
            namespace: 'workspace-context',
            timestamp: new Date(),
            metadata: { worker: 'type-check', errors: errors.slice(0, 20) },
          });
        } catch { /* non-fatal */ }
      }

      return {
        type: 'type-check',
        success: true,
        summary:
          errors.length === 0
            ? 'TypeScript compilation clean — no type errors'
            : `${errors.length} TypeScript error(s) found`,
        output: { errors },
        itemCount: errors.length,
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        type: 'type-check',
        success: false,
        summary: 'Type-check worker failed',
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

export function createTypeCheckWorker(): TypeCheckWorker {
  return new TypeCheckWorker();
}
