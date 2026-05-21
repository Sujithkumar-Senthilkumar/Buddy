/**
 * Buddy Workers — Coverage Worker (Phase 9)
 *
 * Type: 'coverage'
 * Trigger: task_complete:test
 *
 * Reads Vitest/Jest coverage output from the last test run.
 * Looks for a coverage-summary.json or lcov.info in common locations.
 * Reports files below the 80% threshold.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { IWorker, WorkerContext, WorkerResult } from '../types.js';

const COVERAGE_THRESHOLD = 80; // percent

interface CoverageEntry {
  file: string;
  statements: number;
  branches: number;
  functions: number;
  lines: number;
}

// Coverage summary JSON format (Vitest / Istanbul)
interface CoverageSummaryJson {
  total?: {
    statements: { pct: number };
    branches: { pct: number };
    functions: { pct: number };
    lines: { pct: number };
  };
  [filePath: string]: {
    statements: { pct: number };
    branches: { pct: number };
    functions: { pct: number };
    lines: { pct: number };
  } | undefined;
}

const COVERAGE_PATHS = [
  'coverage/coverage-summary.json',
  'coverage-summary.json',
  '.nyc_output/coverage-summary.json',
];

function findCoverageFile(): string | null {
  for (const p of COVERAGE_PATHS) {
    const full = join(process.cwd(), p);
    if (existsSync(full)) return full;
  }
  return null;
}

function parseCoverage(filePath: string): CoverageEntry[] {
  let data: CoverageSummaryJson;
  try {
    data = JSON.parse(readFileSync(filePath, 'utf-8')) as CoverageSummaryJson;
  } catch {
    return [];
  }

  const entries: CoverageEntry[] = [];
  for (const [key, val] of Object.entries(data)) {
    if (key === 'total' || !val) continue;
    entries.push({
      file: relative(process.cwd(), key),
      statements: val.statements.pct,
      branches:   val.branches.pct,
      functions:  val.functions.pct,
      lines:      val.lines.pct,
    });
  }
  return entries;
}

// ============================================================================
// Worker
// ============================================================================

export class CoverageWorker implements IWorker {
  readonly type = 'coverage' as const;

  async run(_context: WorkerContext): Promise<WorkerResult> {
    const start = Date.now();

    try {
      const coverageFile = findCoverageFile();
      if (!coverageFile) {
        return {
          type: 'coverage',
          success: true,
          summary: 'No coverage report found — run tests with coverage first',
          itemCount: 0,
          duration: Date.now() - start,
          completedAt: new Date().toISOString(),
        };
      }

      const entries = parseCoverage(coverageFile);
      const belowThreshold = entries.filter(
        e => e.lines < COVERAGE_THRESHOLD || e.statements < COVERAGE_THRESHOLD,
      );

      if (belowThreshold.length > 0) {
        try {
          const { getHybridBackend, generateMemoryId } = await import('../../memory/index.js');
          const memory = getHybridBackend();
          await memory.initialize();
          await memory.store({
            id: generateMemoryId(),
            content:
              `Coverage below ${COVERAGE_THRESHOLD}%: ${belowThreshold.length} file(s). ` +
              belowThreshold.slice(0, 3)
                .map(e => `${e.file} (lines: ${e.lines.toFixed(1)}%)`)
                .join(', '),
            type: 'context',
            namespace: 'tasks',
            timestamp: new Date(),
            metadata: { worker: 'coverage', belowThreshold: belowThreshold.slice(0, 20) },
          });
        } catch { /* non-fatal */ }
      }

      return {
        type: 'coverage',
        success: true,
        summary:
          belowThreshold.length === 0
            ? `All ${entries.length} files above ${COVERAGE_THRESHOLD}% coverage`
            : `${belowThreshold.length}/${entries.length} files below ${COVERAGE_THRESHOLD}% coverage`,
        output: { entries: entries.slice(0, 30), belowThreshold },
        itemCount: belowThreshold.length,
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        type: 'coverage',
        success: false,
        summary: 'Coverage worker failed',
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

export function createCoverageWorker(): CoverageWorker {
  return new CoverageWorker();
}
