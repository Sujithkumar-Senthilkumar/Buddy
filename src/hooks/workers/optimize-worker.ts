/**
 * Buddy Workers — Optimize Worker (Phase 9)
 *
 * Type: 'optimize'
 * Trigger: scheduled weekly, or manual dispatch
 *
 * Analyses recently-modified source files and identifies common
 * optimisation opportunities using static pattern matching:
 *   - Synchronous blocking calls inside loops
 *   - Large arrays with O(n²) operations
 *   - Repeated property lookups (cache hint)
 *   - Missing async/await patterns
 *   - Bundle-size hints (large imports)
 *
 * Stores suggestions in memory as 'pattern' entries for agent consumption.
 */

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, extname, relative } from 'node:path';
import type { IWorker, WorkerContext, WorkerResult } from '../types.js';

// ============================================================================
// Rules
// ============================================================================

interface OptimiseFinding {
  file: string;
  line: number;
  rule: string;
  impact: 'high' | 'medium' | 'low';
  suggestion: string;
  snippet: string;
}

const RULES: Array<{
  id: string;
  impact: OptimiseFinding['impact'];
  pattern: RegExp;
  suggestion: string;
}> = [
  {
    id: 'sync-in-loop',
    impact: 'high',
    pattern: /for\s*\(.*\)\s*\{[^}]*(?:readFileSync|execSync|readdirSync)/s,
    suggestion: 'Avoid synchronous I/O inside loops — use async/await with Promise.all',
  },
  {
    id: 'array-includes-in-loop',
    impact: 'medium',
    pattern: /for\s*\(.*\)\s*\{[^}]*\.includes\(/s,
    suggestion: 'Consider converting array to Set for O(1) includes() inside loops',
  },
  {
    id: 'missing-promise-all',
    impact: 'medium',
    pattern: /await\s+\w+\(.*\);\s*\n\s*await\s+\w+\(/,
    suggestion: 'Sequential awaits detected — use Promise.all() to run in parallel',
  },
  {
    id: 'repeated-json-parse',
    impact: 'low',
    pattern: /JSON\.parse\([^)]+\)/g,
    suggestion: 'Multiple JSON.parse calls — consider caching the parsed result',
  },
  {
    id: 'large-import',
    impact: 'low',
    pattern: /import\s+\*\s+as\s+\w+\s+from/,
    suggestion: 'Namespace import (import * as) increases bundle size — use named imports',
  },
  {
    id: 'string-concat-loop',
    impact: 'medium',
    pattern: /for\s*\(.*\)\s*\{[^}]*\+=\s*['"`]/s,
    suggestion: 'String concatenation in loop — use Array.push() + join() instead',
  },
  {
    id: 'object-spread-in-loop',
    impact: 'low',
    pattern: /for\s*\(.*\)\s*\{[^}]*\.\.\.\w+/s,
    suggestion: 'Object spread inside loop creates GC pressure — consider Object.assign target',
  },
];

function scanFile(filePath: string): OptimiseFinding[] {
  const findings: OptimiseFinding[] = [];
  let content: string;
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch {
    return findings;
  }

  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    // Check single-line patterns
    for (const rule of RULES) {
      if (rule.pattern.flags.includes('s')) continue; // multi-line — check below
      if (rule.pattern.test(lines[i])) {
        findings.push({
          file: filePath,
          line: i + 1,
          rule: rule.id,
          impact: rule.impact,
          suggestion: rule.suggestion,
          snippet: lines[i].trim().slice(0, 120),
        });
      }
    }
  }

  // Multi-line patterns on full content
  for (const rule of RULES) {
    if (!rule.pattern.flags.includes('s')) continue;
    // Reset lastIndex
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(content)) {
      findings.push({
        file: filePath,
        line: 0, // exact line harder to determine for multi-line
        rule: rule.id,
        impact: rule.impact,
        suggestion: rule.suggestion,
        snippet: '',
      });
    }
    rule.pattern.lastIndex = 0;
  }

  return findings;
}

function collectFiles(dir: string, max = 20): string[] {
  const results: string[] = [];
  try {
    for (const entry of readdirSync(dir)) {
      if (results.length >= max) break;
      if (entry.startsWith('.') || entry === 'node_modules' || entry === 'dist') continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        results.push(...collectFiles(full, max - results.length));
      } else if (['.ts', '.tsx', '.js', '.jsx'].includes(extname(entry))) {
        results.push(full);
      }
    }
  } catch { /* ignore */ }
  return results;
}

// ============================================================================
// Worker
// ============================================================================

export class OptimizeWorker implements IWorker {
  readonly type = 'optimize' as const;

  async run(context: WorkerContext): Promise<WorkerResult> {
    const start = Date.now();

    try {
      const files: string[] = [];
      if (context.file && existsSync(context.file)) {
        files.push(context.file);
      } else {
        const srcDir = join(process.cwd(), 'src');
        if (existsSync(srcDir)) files.push(...collectFiles(srcDir));
      }

      const allFindings = files.flatMap(scanFile);
      const high   = allFindings.filter(f => f.impact === 'high').length;
      const medium = allFindings.filter(f => f.impact === 'medium').length;

      if (allFindings.length > 0) {
        try {
          const { getHybridBackend, generateMemoryId } = await import('../../memory/index.js');
          const memory = getHybridBackend();
          await memory.initialize();
          await memory.store({
            id: generateMemoryId(),
            content:
              `Optimization opportunities: ${allFindings.length} suggestion(s) — ` +
              `${high} high impact, ${medium} medium. ` +
              allFindings.slice(0, 3).map(f =>
                `${relative(process.cwd(), f.file)}: ${f.suggestion.slice(0, 60)}`
              ).join(' | '),
            type: 'pattern',
            namespace: 'patterns',
            timestamp: new Date(),
            metadata: { worker: 'optimize', findings: allFindings.slice(0, 15) },
          });
        } catch { /* non-fatal */ }
      }

      return {
        type: 'optimize',
        success: true,
        summary:
          allFindings.length === 0
            ? `No optimisation issues found in ${files.length} file(s)`
            : `${allFindings.length} optimisation suggestion(s): ${high} high, ${medium} medium`,
        output: { findings: allFindings, filesScanned: files.length },
        itemCount: allFindings.length,
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        type: 'optimize',
        success: false,
        summary: 'Optimize worker failed',
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

export function createOptimizeWorker(): OptimizeWorker {
  return new OptimizeWorker();
}
