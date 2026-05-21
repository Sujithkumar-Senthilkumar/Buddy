/**
 * Buddy Workers — Audit Worker (Phase 9)
 *
 * Type: 'audit'
 * Trigger: post-edit on any .ts/.js file, or manual dispatch
 *
 * Scans a file (or recent workspace files) for common security patterns:
 *   - Hardcoded secrets / API keys
 *   - SQL injection risk (raw string queries)
 *   - Eval / Function constructor usage
 *   - Dangerous shell command patterns
 *   - Missing input validation markers
 *
 * Does NOT call an LLM (providers not available until Phase 11).
 * Uses regex-based static analysis + stores findings in memory.
 */

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';
import type { IWorker, WorkerContext, WorkerResult } from '../types.js';

// ============================================================================
// Security patterns
// ============================================================================

interface SecurityFinding {
  file: string;
  line: number;
  rule: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  snippet: string;
}

const RULES: Array<{
  id: string;
  severity: SecurityFinding['severity'];
  pattern: RegExp;
  message: string;
}> = [
  {
    id: 'hardcoded-secret',
    severity: 'critical',
    pattern: /(?:password|secret|api[_-]?key|auth[_-]?token|private[_-]?key)\s*[:=]\s*['"`][^'"`\s]{8,}['"`]/i,
    message: 'Potential hardcoded secret or API key',
  },
  {
    id: 'eval-usage',
    severity: 'critical',
    pattern: /\beval\s*\(/,
    message: 'eval() usage — remote code execution risk',
  },
  {
    id: 'function-constructor',
    severity: 'high',
    pattern: /new\s+Function\s*\(/,
    message: 'new Function() — dynamic code execution risk',
  },
  {
    id: 'sql-injection',
    severity: 'high',
    pattern: /(?:query|execute|run)\s*\(\s*[`'"]\s*(?:SELECT|INSERT|UPDATE|DELETE|DROP)/i,
    message: 'Potential SQL injection — use parameterised queries',
  },
  {
    id: 'shell-injection',
    severity: 'high',
    pattern: /exec\s*\(\s*[`'"].*\$\{/,
    message: 'Potential shell injection via template literal in exec()',
  },
  {
    id: 'path-traversal',
    severity: 'medium',
    pattern: /readFile\s*\([^,)]*\+[^,)]*['"]\.\.['"]/,
    message: 'Potential path traversal vulnerability',
  },
  {
    id: 'console-log-secret',
    severity: 'low',
    pattern: /console\.log\s*\([^)]*(?:password|secret|token|key)/i,
    message: 'Potential secret logged to console',
  },
  {
    id: 'todo-security',
    severity: 'low',
    pattern: /\/\/\s*TODO.*(?:security|auth|sanitize|validate)/i,
    message: 'Unresolved security TODO comment',
  },
];

function scanFile(filePath: string): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  let content: string;

  try {
    content = readFileSync(filePath, 'utf-8');
  } catch {
    return findings;
  }

  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of RULES) {
      if (rule.pattern.test(line)) {
        findings.push({
          file: filePath,
          line: i + 1,
          rule: rule.id,
          severity: rule.severity,
          snippet: line.trim().slice(0, 120),
        });
      }
    }
  }

  return findings;
}

function collectFiles(dir: string, maxFiles = 20): string[] {
  const results: string[] = [];
  try {
    const entries = readdirSync(dir);
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (entry.startsWith('.') || entry === 'node_modules') continue;
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        results.push(...collectFiles(full, maxFiles - results.length));
      } else if (['.ts', '.js', '.tsx', '.jsx'].includes(extname(entry))) {
        results.push(full);
      }
    }
  } catch { /* ignore */ }
  return results;
}

// ============================================================================
// Worker
// ============================================================================

export class AuditWorker implements IWorker {
  readonly type = 'audit' as const;

  async run(context: WorkerContext): Promise<WorkerResult> {
    const start = Date.now();

    try {
      // Determine files to scan
      const filesToScan: string[] = [];

      if (context.file && existsSync(context.file)) {
        filesToScan.push(resolve(context.file));
      } else {
        // Scan src/ directory if no specific file
        const srcDir = join(process.cwd(), 'src');
        if (existsSync(srcDir)) {
          filesToScan.push(...collectFiles(srcDir, 20));
        }
      }

      const allFindings: SecurityFinding[] = [];
      for (const f of filesToScan) {
        allFindings.push(...scanFile(f));
      }

      // Store findings in memory
      if (allFindings.length > 0) {
        try {
          const { getHybridBackend, generateMemoryId } = await import('../../memory/index.js');
          const memory = getHybridBackend();
          await memory.initialize();
          await memory.store({
            id: generateMemoryId(),
            content:
              `Security audit found ${allFindings.length} issue(s). ` +
              allFindings
                .slice(0, 5)
                .map(f => `[${f.severity}] ${f.rule} in ${f.file}:${f.line}`)
                .join('; '),
            type: 'pattern',
            namespace: 'security',
            timestamp: new Date(),
            metadata: { worker: 'audit', findings: allFindings },
          });
        } catch { /* non-fatal */ }
      }

      const critical = allFindings.filter(f => f.severity === 'critical').length;
      const high     = allFindings.filter(f => f.severity === 'high').length;

      return {
        type: 'audit',
        success: true,
        summary:
          allFindings.length === 0
            ? `Audit clean — ${filesToScan.length} file(s) scanned`
            : `Found ${allFindings.length} issue(s): ${critical} critical, ${high} high`,
        output: { findings: allFindings, filesScanned: filesToScan.length },
        itemCount: allFindings.length,
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        type: 'audit',
        success: false,
        summary: 'Audit worker failed',
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

export function createAuditWorker(): AuditWorker {
  return new AuditWorker();
}
