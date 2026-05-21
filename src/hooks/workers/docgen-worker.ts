/**
 * Buddy Workers — Doc-Gen Worker (Phase 9)
 *
 * Type: 'doc-gen'
 * Trigger: post-edit on source files, or after a 'docs' task completes
 *
 * Checks exported functions and classes for JSDoc presence.
 * Reports which symbols are undocumented.
 * Stores findings in memory so the 'docs' agent can pick them up.
 *
 * Does NOT generate docs itself (needs Phase 11 providers for LLM calls).
 * Acts as the discovery layer that tells docs agents what to document.
 */

import { readFileSync, existsSync } from 'node:fs';
import { basename, extname } from 'node:path';
import type { IWorker, WorkerContext, WorkerResult } from '../types.js';

// ============================================================================
// Helpers
// ============================================================================

interface DocGapFinding {
  file: string;
  symbol: string;
  kind: 'function' | 'class' | 'const';
  line: number;
  hasDoc: boolean;
}

/**
 * Very simple JSDoc detector: look for `* ` block comment on the line(s)
 * immediately before the declaration.
 */
function hasJsDocBefore(lines: string[], declarationLine: number): boolean {
  // Look up to 5 lines back for closing */ 
  for (let i = declarationLine - 1; i >= Math.max(0, declarationLine - 5); i--) {
    const trimmed = lines[i].trim();
    if (trimmed.endsWith('*/')) return true;
    if (trimmed === '') continue;
    break;
  }
  return false;
}

function analyseFile(filePath: string): DocGapFinding[] {
  let content: string;
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch {
    return [];
  }

  const lines = content.split('\n');
  const findings: DocGapFinding[] = [];

  const patterns: Array<{ kind: DocGapFinding['kind']; re: RegExp }> = [
    { kind: 'function', re: /^export\s+(?:async\s+)?function\s+(\w+)/  },
    { kind: 'class',    re: /^export\s+(?:abstract\s+)?class\s+(\w+)/  },
    { kind: 'const',    re: /^export\s+const\s+(\w+)\s*[:=]/           },
  ];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimStart();
    for (const { kind, re } of patterns) {
      const m = re.exec(line);
      if (m) {
        findings.push({
          file: filePath,
          symbol: m[1],
          kind,
          line: i + 1,
          hasDoc: hasJsDocBefore(lines, i),
        });
      }
    }
  }

  return findings;
}

// ============================================================================
// Worker
// ============================================================================

export class DocGenWorker implements IWorker {
  readonly type = 'doc-gen' as const;

  async run(context: WorkerContext): Promise<WorkerResult> {
    const start = Date.now();

    try {
      if (!context.file || !existsSync(context.file)) {
        return {
          type: 'doc-gen',
          success: true,
          summary: 'No file specified for doc-gen',
          itemCount: 0,
          duration: Date.now() - start,
          completedAt: new Date().toISOString(),
        };
      }

      const findings = analyseFile(context.file);
      const undocumented = findings.filter(f => !f.hasDoc);
      const file = context.file;

      if (undocumented.length > 0) {
        try {
          const { getHybridBackend, generateMemoryId } = await import('../../memory/index.js');
          const memory = getHybridBackend();
          await memory.initialize();
          await memory.store({
            id: generateMemoryId(),
            content:
              `Doc gaps in ${basename(file)}: ${undocumented.length} undocumented export(s): ` +
              undocumented.map(f => `${f.kind} ${f.symbol}`).join(', '),
            type: 'context',
            namespace: 'workspace-context',
            timestamp: new Date(),
            metadata: {
              worker: 'doc-gen',
              file,
              undocumented: undocumented.map(f => ({ symbol: f.symbol, kind: f.kind, line: f.line })),
            },
          });
        } catch { /* non-fatal */ }
      }

      return {
        type: 'doc-gen',
        success: true,
        summary:
          undocumented.length === 0
            ? `All ${findings.length} exports in ${basename(file)} are documented`
            : `${undocumented.length}/${findings.length} exports missing JSDoc in ${basename(file)}`,
        output: {
          file,
          totalExports: findings.length,
          documented: findings.filter(f => f.hasDoc).length,
          undocumented: undocumented.map(f => ({ symbol: f.symbol, kind: f.kind, line: f.line })),
        },
        itemCount: undocumented.length,
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        type: 'doc-gen',
        success: false,
        summary: 'Doc-gen worker failed',
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

export function createDocGenWorker(): DocGenWorker {
  return new DocGenWorker();
}
