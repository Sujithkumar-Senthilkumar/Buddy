/**
 * Buddy Workers — Test Gap Worker (Phase 9)
 *
 * Type: 'test-gap'
 * Trigger: post-edit on non-test source files
 *
 * For each source file, checks if a corresponding test file exists.
 * Also scans exported functions/classes to estimate untested surface area.
 * Stores findings in memory for the tester agent to act on later.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, basename, extname, dirname, relative } from 'node:path';
import type { IWorker, WorkerContext, WorkerResult } from '../types.js';

// ============================================================================
// Helpers
// ============================================================================

interface TestGapFinding {
  sourceFile: string;
  hasTestFile: boolean;
  testFileCandidates: string[];
  exportedSymbols: string[];
  missingCoverage: string[];
}

/** Possible test file locations for a given source file */
function testFileCandidates(sourceFile: string): string[] {
  const dir = dirname(sourceFile);
  const name = basename(sourceFile, extname(sourceFile));
  const ext = extname(sourceFile);

  return [
    join(dir, `${name}.test${ext}`),
    join(dir, `${name}.spec${ext}`),
    join(dir, '__tests__', `${name}.test${ext}`),
    join(dir, '__tests__', `${name}.spec${ext}`),
    // one level up — common monorepo pattern
    join(dir, '..', '__tests__', `${name}.test${ext}`),
    join(dir, '..', 'tests', `${name}.test${ext}`),
  ];
}

/** Extract exported function / class names from source */
function extractExports(filePath: string): string[] {
  let src: string;
  try {
    src = readFileSync(filePath, 'utf-8');
  } catch {
    return [];
  }

  const symbols: string[] = [];
  // export function foo / export async function foo
  for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)) {
    symbols.push(m[1]);
  }
  // export class Foo
  for (const m of src.matchAll(/export\s+class\s+(\w+)/g)) {
    symbols.push(m[1]);
  }
  // export const foo = / export const foo: ...
  for (const m of src.matchAll(/export\s+const\s+(\w+)\s*[=:]/g)) {
    symbols.push(m[1]);
  }
  return [...new Set(symbols)];
}

/** Check which exported symbols appear in the test file */
function findTestedSymbols(testFile: string, symbols: string[]): Set<string> {
  let src: string;
  try {
    src = readFileSync(testFile, 'utf-8');
  } catch {
    return new Set();
  }
  return new Set(symbols.filter(s => src.includes(s)));
}

function analyseFile(sourceFile: string): TestGapFinding {
  const candidates = testFileCandidates(sourceFile);
  const existingTest = candidates.find(c => existsSync(c));
  const exports = extractExports(sourceFile);
  let missing = exports;

  if (existingTest) {
    const tested = findTestedSymbols(existingTest, exports);
    missing = exports.filter(s => !tested.has(s));
  }

  return {
    sourceFile,
    hasTestFile: !!existingTest,
    testFileCandidates: candidates,
    exportedSymbols: exports,
    missingCoverage: missing,
  };
}

function collectSourceFiles(dir: string, max = 30): string[] {
  const results: string[] = [];
  try {
    const entries = readdirSync(dir);
    for (const entry of entries) {
      if (results.length >= max) break;
      if (entry.startsWith('.') || entry === 'node_modules' || entry === 'dist') continue;
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        results.push(...collectSourceFiles(full, max - results.length));
      } else {
        const ext = extname(entry);
        if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
          // Skip test files
          if (/\.(test|spec)\.|__tests__/.test(entry)) continue;
          results.push(full);
        }
      }
    }
  } catch { /* ignore */ }
  return results;
}

// ============================================================================
// Worker
// ============================================================================

export class TestGapWorker implements IWorker {
  readonly type = 'test-gap' as const;

  async run(context: WorkerContext): Promise<WorkerResult> {
    const start = Date.now();

    try {
      const files: string[] = [];

      if (context.file && existsSync(context.file)) {
        files.push(context.file);
      } else {
        const srcDir = join(process.cwd(), 'src');
        if (existsSync(srcDir)) {
          files.push(...collectSourceFiles(srcDir, 30));
        }
      }

      const findings: TestGapFinding[] = files.map(analyseFile);
      const gaps = findings.filter(f => !f.hasTestFile || f.missingCoverage.length > 0);
      const noTest = findings.filter(f => !f.hasTestFile);

      // Store in memory
      if (gaps.length > 0) {
        try {
          const { getHybridBackend, generateMemoryId } = await import('../../memory/index.js');
          const memory = getHybridBackend();
          await memory.initialize();
          await memory.store({
            id: generateMemoryId(),
            content:
              `Test gaps detected: ${noTest.length} files missing tests, ` +
              `${gaps.length} files with partial coverage. ` +
              noTest
                .slice(0, 3)
                .map(f => relative(process.cwd(), f.sourceFile))
                .join(', '),
            type: 'pattern',
            namespace: 'tasks',
            timestamp: new Date(),
            metadata: { worker: 'test-gap', findings: gaps.slice(0, 10) },
          });
        } catch { /* non-fatal */ }
      }

      return {
        type: 'test-gap',
        success: true,
        summary:
          gaps.length === 0
            ? `All ${files.length} source files have test coverage`
            : `${noTest.length}/${files.length} files missing tests, ` +
              `${gaps.length} with coverage gaps`,
        output: { findings, gaps: gaps.length, noTest: noTest.length, total: files.length },
        itemCount: gaps.length,
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        type: 'test-gap',
        success: false,
        summary: 'Test-gap worker failed',
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

export function createTestGapWorker(): TestGapWorker {
  return new TestGapWorker();
}
