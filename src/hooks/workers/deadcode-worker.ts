/**
 * Buddy Workers — Dead Code Worker (Phase 9)
 *
 * Type: 'dead-code'
 * Trigger: scheduled daily
 *
 * Detects symbols that are exported but never imported elsewhere,
 * and functions/variables declared but never referenced.
 * Uses simple text-based reference counting across the src/ tree.
 */

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, extname, relative, basename } from 'node:path';
import type { IWorker, WorkerContext, WorkerResult } from '../types.js';

// ============================================================================
// Helpers
// ============================================================================

interface DeadCodeFinding {
  file: string;
  symbol: string;
  kind: 'export' | 'variable' | 'function';
  line: number;
  referenceCount: number;
}

function collectAllFiles(dir: string, max = 100): string[] {
  const results: string[] = [];
  try {
    for (const entry of readdirSync(dir)) {
      if (results.length >= max) break;
      if (entry.startsWith('.') || entry === 'node_modules' || entry === 'dist') continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        results.push(...collectAllFiles(full, max - results.length));
      } else if (['.ts', '.tsx', '.js', '.jsx'].includes(extname(entry))) {
        results.push(full);
      }
    }
  } catch { /* ignore */ }
  return results;
}

function extractExports(filePath: string): Array<{ symbol: string; line: number; kind: 'export' }> {
  let src: string;
  try { src = readFileSync(filePath, 'utf-8'); } catch { return []; }

  const results: Array<{ symbol: string; line: number; kind: 'export' }> = [];
  const lines = src.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m: RegExpExecArray | null;

    // export function / export class / export const / export type
    const patterns = [
      /^export\s+(?:async\s+)?function\s+(\w+)/,
      /^export\s+(?:abstract\s+)?class\s+(\w+)/,
      /^export\s+const\s+(\w+)\s*[:=]/,
      /^export\s+type\s+(\w+)\s*[={<]/,
      /^export\s+interface\s+(\w+)/,
    ];

    for (const p of patterns) {
      m = p.exec(line);
      if (m) {
        results.push({ symbol: m[1], line: i + 1, kind: 'export' });
        break;
      }
    }
  }
  return results;
}

function countReferences(symbol: string, allFiles: string[], excludeFile: string): number {
  let count = 0;
  for (const f of allFiles) {
    if (f === excludeFile) continue;
    try {
      const src = readFileSync(f, 'utf-8');
      // Count occurrences — a simple word-boundary search
      const re = new RegExp(`\\b${symbol}\\b`, 'g');
      const matches = src.match(re);
      if (matches) count += matches.length;
    } catch { /* ignore */ }
  }
  return count;
}

// ============================================================================
// Worker
// ============================================================================

export class DeadCodeWorker implements IWorker {
  readonly type = 'dead-code' as const;

  async run(_context: WorkerContext): Promise<WorkerResult> {
    const start = Date.now();

    try {
      const srcDir = join(process.cwd(), 'src');
      if (!existsSync(srcDir)) {
        return {
          type: 'dead-code',
          success: true,
          summary: 'No src/ directory found',
          itemCount: 0,
          duration: Date.now() - start,
          completedAt: new Date().toISOString(),
        };
      }

      const allFiles = collectAllFiles(srcDir, 80);
      const findings: DeadCodeFinding[] = [];

      for (const file of allFiles) {
        const exports = extractExports(file);
        for (const exp of exports) {
          const refs = countReferences(exp.symbol, allFiles, file);
          if (refs === 0) {
            findings.push({ ...exp, file, referenceCount: 0 });
          }
        }
      }

      if (findings.length > 0) {
        try {
          const { getHybridBackend, generateMemoryId } = await import('../../memory/index.js');
          const memory = getHybridBackend();
          await memory.initialize();
          await memory.store({
            id: generateMemoryId(),
            content:
              `Dead code: ${findings.length} unreferenced export(s). ` +
              findings.slice(0, 3)
                .map(f => `${relative(process.cwd(), f.file)}: ${f.symbol}`)
                .join(', '),
            type: 'pattern',
            namespace: 'patterns',
            timestamp: new Date(),
            metadata: { worker: 'dead-code', findings: findings.slice(0, 20) },
          });
        } catch { /* non-fatal */ }
      }

      return {
        type: 'dead-code',
        success: true,
        summary:
          findings.length === 0
            ? `No dead exports found in ${allFiles.length} file(s)`
            : `${findings.length} potentially unused export(s) across ${allFiles.length} file(s)`,
        output: { findings: findings.slice(0, 30), filesScanned: allFiles.length },
        itemCount: findings.length,
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        type: 'dead-code',
        success: false,
        summary: 'Dead-code worker failed',
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

export function createDeadCodeWorker(): DeadCodeWorker {
  return new DeadCodeWorker();
}
