/**
 * Buddy Workers — Perf Profile Worker (Phase 9)
 *
 * Type: 'perf-profile'
 * Trigger: manual dispatch only
 *
 * Analyses source files for performance anti-patterns using static analysis.
 * Since V8 profiling requires runtime execution (not available here),
 * this worker does static performance pattern detection:
 *   - Synchronous blocking calls (execSync, readFileSync) in hot paths
 *   - Unbounded loops (while(true), for without break condition)
 *   - Large object allocations in tight loops
 *   - Missing memoisation hints
 *   - N+1 query patterns
 *
 * Stores findings in memory as pattern entries.
 */

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, extname, relative } from 'node:path';
import type { IWorker, WorkerContext, WorkerResult } from '../types.js';

// ============================================================================
// Rules
// ============================================================================

interface PerfFinding {
  file: string;
  line: number;
  rule: string;
  impact: 'critical' | 'high' | 'medium' | 'low';
  description: string;
  snippet: string;
}

const PERF_RULES: Array<{
  id: string;
  impact: PerfFinding['impact'];
  pattern: RegExp;
  description: string;
}> = [
  {
    id: 'sync-io-hotpath',
    impact: 'high',
    pattern: /(?:readFileSync|writeFileSync|execSync|readdirSync)\s*\(/,
    description: 'Synchronous I/O call — blocks the event loop. Use async variants.',
  },
  {
    id: 'unbounded-while',
    impact: 'high',
    pattern: /while\s*\(\s*true\s*\)/,
    description: 'Unbounded while(true) loop — ensure break condition exists.',
  },
  {
    id: 'json-in-loop',
    impact: 'medium',
    pattern: /JSON\.(?:parse|stringify)\s*\(/,
    description: 'JSON serialisation in potentially hot path — cache if repeated.',
  },
  {
    id: 'regex-in-loop',
    impact: 'medium',
    pattern: /new\s+RegExp\s*\(/,
    description: 'Dynamic RegExp construction — compile once outside the loop.',
  },
  {
    id: 'array-spread-accumulate',
    impact: 'medium',
    pattern: /\[\.\.\.[\w\s]+,\s*\.\.\.[\w\s]+\]/,
    description: 'Repeated array spread accumulation — use push() for O(1) appends.',
  },
  {
    id: 'n-plus-one-query',
    impact: 'critical',
    pattern: /for\s*\(.*\)\s*\{[^}]*(?:await\s+\w+\.(?:find|query|get|fetch))/s,
    description: 'Potential N+1 query pattern — batch with findMany/getAll instead.',
  },
  {
    id: 'missing-cache',
    impact: 'low',
    pattern: /function\s+\w+\([^)]*\)\s*\{[^}]*return\s+\w+\.map\(/s,
    description: 'Uncached computed result from .map() — consider memoisation.',
  },
];

function scanFile(filePath: string): PerfFinding[] {
  const findings: PerfFinding[] = [];
  let content: string;
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch {
    return findings;
  }

  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of PERF_RULES) {
      if (rule.pattern.flags.includes('s')) continue; // multi-line handled below
      if (rule.pattern.test(line)) {
        findings.push({
          file: filePath,
          line: i + 1,
          rule: rule.id,
          impact: rule.impact,
          description: rule.description,
          snippet: line.trim().slice(0, 120),
        });
      }
    }
  }

  // Multi-line rules on full content
  for (const rule of PERF_RULES) {
    if (!rule.pattern.flags.includes('s')) continue;
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(content)) {
      findings.push({
        file: filePath,
        line: 0,
        rule: rule.id,
        impact: rule.impact,
        description: rule.description,
        snippet: '',
      });
    }
    rule.pattern.lastIndex = 0;
  }

  return findings;
}

function collectFiles(dir: string, max = 30): string[] {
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

export class PerfProfileWorker implements IWorker {
  readonly type = 'perf-profile' as const;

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
      const critical = allFindings.filter(f => f.impact === 'critical').length;
      const high     = allFindings.filter(f => f.impact === 'high').length;

      if (allFindings.length > 0) {
        try {
          const { getHybridBackend, generateMemoryId } = await import('../../memory/index.js');
          const memory = getHybridBackend();
          await memory.initialize();
          await memory.store({
            id: generateMemoryId(),
            content:
              `Performance profile: ${allFindings.length} issue(s) — ` +
              `${critical} critical, ${high} high. ` +
              allFindings.slice(0, 2)
                .map(f => `${relative(process.cwd(), f.file)}: ${f.description.slice(0, 60)}`)
                .join(' | '),
            type: 'pattern',
            namespace: 'patterns',
            timestamp: new Date(),
            metadata: { worker: 'perf-profile', findings: allFindings.slice(0, 15) },
          });
        } catch { /* non-fatal */ }
      }

      return {
        type: 'perf-profile',
        success: true,
        summary:
          allFindings.length === 0
            ? `No performance issues in ${files.length} file(s)`
            : `${allFindings.length} performance issue(s): ${critical} critical, ${high} high`,
        output: { findings: allFindings, filesScanned: files.length },
        itemCount: allFindings.length,
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        type: 'perf-profile',
        success: false,
        summary: 'Perf-profile worker failed',
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

export function createPerfProfileWorker(): PerfProfileWorker {
  return new PerfProfileWorker();
}
