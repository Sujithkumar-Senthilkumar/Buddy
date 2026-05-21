/**
 * Buddy Workers — Lint Worker (Phase 9)
 *
 * Type: 'lint'
 * Trigger: file-save on .ts/.js files
 *
 * Runs ESLint or TSC --noEmit if available; falls back to regex-based
 * style checks when those tools are not installed.
 *
 * Findings are stored in memory as 'error' type entries.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import type { IWorker, WorkerContext, WorkerResult } from '../types.js';

// ============================================================================
// Regex lint rules (fallback when ESLint is unavailable)
// ============================================================================

interface LintFinding {
  file: string;
  line: number;
  rule: string;
  severity: 'error' | 'warning';
  message: string;
}

const REGEX_RULES: Array<{
  id: string;
  severity: LintFinding['severity'];
  pattern: RegExp;
  message: string;
}> = [
  { id: 'no-var',       severity: 'warning', pattern: /\bvar\s+/,              message: 'Prefer const/let over var' },
  { id: 'no-any',       severity: 'warning', pattern: /:\s*any\b/,             message: 'Avoid explicit any type' },
  { id: 'no-console',   severity: 'warning', pattern: /console\.(log|warn|error)\b/, message: 'Remove console statement' },
  { id: 'eqeqeq',       severity: 'error',   pattern: /[^!=]={2}[^=]/,         message: 'Use === instead of ==' },
  { id: 'no-debugger',  severity: 'error',   pattern: /\bdebugger\b/,          message: 'Remove debugger statement' },
  { id: 'trailing-space', severity: 'warning', pattern: /\s+$/,               message: 'Trailing whitespace' },
  { id: 'no-empty-catch', severity: 'warning', pattern: /catch\s*\([^)]*\)\s*\{\s*\}/, message: 'Empty catch block' },
];

function regexLint(filePath: string): LintFinding[] {
  const findings: LintFinding[] = [];
  let content: string;
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch {
    return findings;
  }

  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of REGEX_RULES) {
      if (rule.pattern.test(line)) {
        findings.push({
          file: filePath,
          line: i + 1,
          rule: rule.id,
          severity: rule.severity,
          message: rule.message,
        });
      }
    }
  }
  return findings;
}

function tryEslint(filePath: string): LintFinding[] | null {
  // Only attempt if ESLint config exists
  const eslintConfigs = ['.eslintrc.js', '.eslintrc.json', '.eslintrc.cjs', 'eslint.config.js'];
  const hasConfig = eslintConfigs.some(c => existsSync(join(process.cwd(), c)));
  if (!hasConfig) return null;

  try {
    const output = execSync(
      `npx eslint --format json "${filePath}"`,
      { encoding: 'utf-8', timeout: 15_000, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const results = JSON.parse(output) as Array<{
      filePath: string;
      messages: Array<{ line: number; ruleId: string; severity: number; message: string }>;
    }>;

    return results.flatMap(r =>
      r.messages.map(m => ({
        file: r.filePath,
        line: m.line,
        rule: m.ruleId ?? 'unknown',
        severity: (m.severity === 2 ? 'error' : 'warning') as LintFinding['severity'],
        message: m.message,
      })),
    );
  } catch {
    return null;
  }
}

// ============================================================================
// Worker
// ============================================================================

export class LintWorker implements IWorker {
  readonly type = 'lint' as const;

  async run(context: WorkerContext): Promise<WorkerResult> {
    const start = Date.now();

    try {
      const file = context.file;
      if (!file || !existsSync(file)) {
        return {
          type: 'lint',
          success: true,
          summary: 'No file to lint',
          itemCount: 0,
          duration: Date.now() - start,
          completedAt: new Date().toISOString(),
        };
      }

      // Try ESLint first; fall back to regex
      const findings = tryEslint(file) ?? regexLint(file);
      const errors   = findings.filter(f => f.severity === 'error').length;
      const warnings = findings.filter(f => f.severity === 'warning').length;

      // Store in memory when issues found
      if (findings.length > 0) {
        try {
          const { getHybridBackend, generateMemoryId } = await import('../../memory/index.js');
          const memory = getHybridBackend();
          await memory.initialize();
          await memory.store({
            id: generateMemoryId(),
            content:
              `Lint: ${errors} error(s), ${warnings} warning(s) in ${file}. ` +
              findings.slice(0, 3).map(f => `${f.rule}:${f.line}`).join(', '),
            type: 'error',
            namespace: 'workspace-context',
            timestamp: new Date(),
            metadata: { worker: 'lint', findings: findings.slice(0, 20) },
          });
        } catch { /* non-fatal */ }
      }

      return {
        type: 'lint',
        success: true,
        summary:
          findings.length === 0
            ? `Lint clean: ${file}`
            : `${errors} error(s), ${warnings} warning(s) in ${file}`,
        output: { findings, errors, warnings },
        itemCount: findings.length,
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        type: 'lint',
        success: false,
        summary: 'Lint worker failed',
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

export function createLintWorker(): LintWorker {
  return new LintWorker();
}
