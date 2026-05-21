/**
 * Buddy Workers — Dependency Worker (Phase 9)
 *
 * Type: 'dependency'
 * Trigger: scheduled daily
 *
 * Reads package.json, compares declared versions against the npm registry
 * (using `npm outdated --json` if available), and flags:
 *   - Packages with known vulnerabilities (via `npm audit --json`)
 *   - Outdated major versions
 *
 * Falls back to a simple package.json analysis when npm is unavailable.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import type { IWorker, WorkerContext, WorkerResult } from '../types.js';

// ============================================================================
// Types
// ============================================================================

interface OutdatedEntry {
  name: string;
  current: string;
  wanted: string;
  latest: string;
  type: 'dependencies' | 'devDependencies';
}

interface VulnerabilityEntry {
  name: string;
  severity: 'critical' | 'high' | 'moderate' | 'low' | 'info';
  title: string;
  fixAvailable: boolean;
}

// ============================================================================
// Helpers
// ============================================================================

function runNpmOutdated(): OutdatedEntry[] {
  try {
    const output = execSync('npm outdated --json', {
      encoding: 'utf-8',
      timeout: 30_000,
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: process.cwd(),
    });
    const data = JSON.parse(output) as Record<string, {
      current: string; wanted: string; latest: string; type: string;
    }>;
    return Object.entries(data).map(([name, v]) => ({
      name,
      current: v.current ?? '',
      wanted:  v.wanted  ?? '',
      latest:  v.latest  ?? '',
      type: (v.type === 'devDependencies' ? 'devDependencies' : 'dependencies') as OutdatedEntry['type'],
    }));
  } catch {
    return [];
  }
}

function runNpmAudit(): VulnerabilityEntry[] {
  try {
    const output = execSync('npm audit --json', {
      encoding: 'utf-8',
      timeout: 30_000,
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: process.cwd(),
    });
    const data = JSON.parse(output) as {
      vulnerabilities?: Record<string, {
        severity: string;
        title?: string;
        name?: string;
        fixAvailable?: boolean | { name: string };
      }>;
    };
    if (!data.vulnerabilities) return [];

    return Object.entries(data.vulnerabilities).map(([name, v]) => ({
      name,
      severity: v.severity as VulnerabilityEntry['severity'],
      title: v.title ?? 'Unknown vulnerability',
      fixAvailable: !!v.fixAvailable,
    }));
  } catch {
    return [];
  }
}

function pinVersionAnalysis(): Array<{ name: string; version: string; issue: string }> {
  const pkgPath = join(process.cwd(), 'package.json');
  if (!existsSync(pkgPath)) return [];

  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    const issues: Array<{ name: string; version: string; issue: string }> = [];
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };

    for (const [name, ver] of Object.entries(allDeps)) {
      if (ver === '*' || ver === 'latest') {
        issues.push({ name, version: ver, issue: 'Unpinned version — may cause reproducibility issues' });
      } else if (ver.startsWith('^') && ver.split('.')[0] === '^0') {
        issues.push({ name, version: ver, issue: 'Pre-1.0 caret range — breaking changes likely on minor updates' });
      }
    }
    return issues;
  } catch {
    return [];
  }
}

// ============================================================================
// Worker
// ============================================================================

export class DependencyWorker implements IWorker {
  readonly type = 'dependency' as const;

  async run(_context: WorkerContext): Promise<WorkerResult> {
    const start = Date.now();

    try {
      const pkgPath = join(process.cwd(), 'package.json');
      if (!existsSync(pkgPath)) {
        return {
          type: 'dependency',
          success: true,
          summary: 'No package.json found',
          itemCount: 0,
          duration: Date.now() - start,
          completedAt: new Date().toISOString(),
        };
      }

      const outdated      = runNpmOutdated();
      const vulnerabilities = runNpmAudit();
      const pinIssues     = pinVersionAnalysis();

      const critical = vulnerabilities.filter(v => v.severity === 'critical' || v.severity === 'high');
      const totalIssues = outdated.length + vulnerabilities.length + pinIssues.length;

      if (totalIssues > 0) {
        try {
          const { getHybridBackend, generateMemoryId } = await import('../../memory/index.js');
          const memory = getHybridBackend();
          await memory.initialize();
          await memory.store({
            id: generateMemoryId(),
            content:
              `Dependency check: ${outdated.length} outdated, ` +
              `${vulnerabilities.length} vulnerabilities (${critical.length} critical/high), ` +
              `${pinIssues.length} version pin issues`,
            type: 'pattern',
            namespace: 'security',
            timestamp: new Date(),
            metadata: { worker: 'dependency', outdated, vulnerabilities, pinIssues },
          });
        } catch { /* non-fatal */ }
      }

      return {
        type: 'dependency',
        success: true,
        summary:
          totalIssues === 0
            ? 'Dependencies clean — no issues found'
            : `${totalIssues} dependency issue(s): ${outdated.length} outdated, ` +
              `${critical.length} critical/high vulnerabilities`,
        output: { outdated, vulnerabilities, pinIssues },
        itemCount: totalIssues,
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        type: 'dependency',
        success: false,
        summary: 'Dependency worker failed',
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

export function createDependencyWorker(): DependencyWorker {
  return new DependencyWorker();
}
