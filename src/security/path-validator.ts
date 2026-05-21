/**
 * Buddy Security — Path Validator (Phase 10)
 *
 * Prevents path traversal attacks by confining all file operations to a set
 * of pre-approved root directories. Any path outside those roots is rejected.
 *
 * Used in:
 *   - src/memory/          — validate storage paths before reads/writes
 *   - src/hooks/workers/   — validate file arguments passed to workers
 *   - src/tools/           — validate file paths in tool arguments
 *
 * Zero external dependencies — uses Node.js built-in 'path' and 'fs/promises'.
 */

import path from 'node:path';
import fs from 'node:fs';
import type { PathValidationResult } from './types.js';

// ============================================================================
// PathValidator
// ============================================================================

export class PathValidator {
  private readonly allowedRoots: string[];
  private readonly stats = { total: 0, blocked: 0 };

  /**
   * @param allowedRoots Absolute directory paths that are safe to access.
   *   Trailing separators are stripped and paths are normalised.
   *   Defaults to [process.cwd()] when the array is empty.
   */
  constructor(allowedRoots: string[] = []) {
    const roots = allowedRoots.length > 0 ? allowedRoots : [process.cwd()];
    this.allowedRoots = roots.map(r => path.normalize(r).replace(/[/\\]+$/, ''));
  }

  /**
   * Returns true if the given path is within one of the allowed roots.
   */
  isAllowed(filePath: string): boolean {
    this.stats.total++;
    const result = this.doValidate(filePath);
    if (!result.valid) this.stats.blocked++;
    return result.valid;
  }

  /**
   * Validate a path and return a result with a human-readable reason on failure.
   */
  validate(filePath: string): PathValidationResult {
    this.stats.total++;
    const result = this.doValidate(filePath);
    if (!result.valid) this.stats.blocked++;
    return result;
  }

  /**
   * Normalize the path and return the safe absolute path.
   * Throws if the path is not within an allowed root.
   */
  normalize(filePath: string): string {
    const result = this.doValidate(filePath);
    if (!result.valid) {
      throw new Error(`Path not allowed: "${filePath}". ${result.reason}`);
    }
    return result.normalizedPath;
  }

  /**
   * Async check — returns true only if the path is allowed AND readable.
   */
  async isAccessible(filePath: string): Promise<boolean> {
    if (!this.isAllowed(filePath)) return false;
    try {
      await fs.promises.access(filePath, fs.constants.R_OK);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Returns a safe relative path from `base`.
   * Throws if filePath escapes base or is outside the allowed roots.
   */
  toRelative(filePath: string, base: string): string {
    const normalizedFile = this.normalize(filePath);
    const normalizedBase = path.normalize(base);
    const relative = path.relative(normalizedBase, normalizedFile);

    if (relative.startsWith('..')) {
      throw new Error(`Path escapes base directory: "${filePath}" relative to "${base}"`);
    }

    return relative;
  }

  getAllowedRoots(): string[] {
    return [...this.allowedRoots];
  }

  getStats(): { total: number; blocked: number } {
    return { ...this.stats };
  }

  // ----------------------------------------------------------------------------
  // Private
  // ----------------------------------------------------------------------------

  private doValidate(filePath: string): PathValidationResult {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      return { valid: false, normalizedPath: '', reason: 'Path must be a non-empty string' };
    }

    // Null byte injection
    if (/\x00/.test(filePath)) {
      return { valid: false, normalizedPath: '', reason: 'Null byte detected in path' };
    }

    const normalized = path.normalize(filePath);

    // Traversal check on the post-normalize path too (catches encoded variants)
    if (normalized.includes('..')) {
      return { valid: false, normalizedPath: normalized, reason: 'Path traversal detected (..)' };
    }

    const isUnderRoot = this.allowedRoots.some(root => {
      const rel = path.relative(root, normalized);
      // rel must be non-empty, not start with '..', and not be absolute
      return rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel);
    });

    if (!isUnderRoot) {
      return {
        valid: false,
        normalizedPath: normalized,
        reason: `"${normalized}" is outside allowed roots: [${this.allowedRoots.join(', ')}]`,
      };
    }

    return { valid: true, normalizedPath: normalized };
  }
}

// ============================================================================
// Singleton
// ============================================================================

let _instance: PathValidator | null = null;

/**
 * Return the shared PathValidator singleton.
 * Pass allowedRoots only on first call — subsequent calls reuse the instance.
 */
export function getPathValidator(allowedRoots?: string[]): PathValidator {
  if (!_instance) _instance = new PathValidator(allowedRoots);
  return _instance;
}

/** Create a new independent PathValidator instance. */
export function createPathValidator(allowedRoots: string[] = []): PathValidator {
  return new PathValidator(allowedRoots);
}

/** Reset the singleton (testing only). */
export function resetPathValidator(): void {
  _instance = null;
}
