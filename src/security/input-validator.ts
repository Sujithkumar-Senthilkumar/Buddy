/**
 * Buddy Security — Input Validator (Phase 10)
 *
 * Gate 2 (sanitization): validates and sanitizes every string or object
 * that enters the system at MCP server boundaries, tool handlers, and
 * agent task descriptions.
 *
 * Used in:
 *   - src/mcp/server.ts         — validate every incoming request payload
 *   - src/agents/agent-runner.ts — validate task descriptions
 *   - src/tools/                 — validate all tool arguments
 *
 * Zero external dependencies beyond zod (already installed).
 */

import { type ZodSchema } from 'zod';
import type { StringValidationOptions } from './types.js';

// ============================================================================
// Dangerous Pattern Registry
// ============================================================================

interface DangerousPattern {
  pattern: RegExp;
  label: string;
}

const DANGEROUS_PATTERNS: DangerousPattern[] = [
  { pattern: /\.\.[/\\]/g,          label: 'path traversal (..)' },
  { pattern: /<script[\s>]/gi,       label: 'XSS (<script>)' },
  { pattern: /javascript:/gi,        label: 'JS scheme injection (javascript:)' },
  { pattern: /on\w+\s*=/gi,          label: 'event handler injection (onXxx=)' },
  { pattern: /\beval\s*\(/gi,        label: 'eval() injection' },
  { pattern: /\bexec\s*\(/gi,        label: 'exec() injection' },
  { pattern: /process\.env\b/gi,     label: 'process.env access' },
  { pattern: /\$\{[^}]*\}/g,         label: 'template literal injection (${...})' },
  { pattern: /<!--[\s\S]*?-->/g,      label: 'HTML comment injection' },
  { pattern: /\x00/g,                label: 'null byte injection' },
];

// ============================================================================
// Defaults
// ============================================================================

const DEFAULTS: Required<StringValidationOptions> = {
  maxLength:     10_000,
  minLength:     0,
  allowHtml:     false,
  allowNewlines: true,
  trim:          true,
};

// ============================================================================
// InputValidator
// ============================================================================

export class InputValidator {
  private readonly stats = { total: 0, blocked: 0 };

  /**
   * Validate and sanitize a string input.
   *
   * Throws a descriptive Error if the input fails any check.
   * Returns the (optionally trimmed) sanitized string on success.
   */
  validateString(input: unknown, options?: StringValidationOptions): string {
    this.stats.total++;

    if (input === null || input === undefined) {
      this.stats.blocked++;
      throw new Error('Input must not be null or undefined');
    }

    if (typeof input !== 'string') {
      this.stats.blocked++;
      throw new Error(`Input must be a string, got ${typeof input}`);
    }

    const opts: Required<StringValidationOptions> = { ...DEFAULTS, ...options };
    const value = opts.trim ? input.trim() : input;

    if (value.length < opts.minLength) {
      this.stats.blocked++;
      throw new Error(`Input too short: minimum ${opts.minLength} chars, got ${value.length}`);
    }

    if (value.length > opts.maxLength) {
      this.stats.blocked++;
      throw new Error(`Input too long: maximum ${opts.maxLength} chars, got ${value.length}`);
    }

    if (!opts.allowNewlines && /[\r\n]/.test(value)) {
      this.stats.blocked++;
      throw new Error('Input must not contain newline characters');
    }

    if (!opts.allowHtml) {
      const dangerous = this.findDangerousPatterns(value);
      if (dangerous.length > 0) {
        this.stats.blocked++;
        throw new Error(`Input contains dangerous patterns: ${dangerous.join(', ')}`);
      }
    }

    return value;
  }

  /**
   * Validate an unknown value against a Zod schema.
   * Returns the parsed, type-safe value on success; throws on failure.
   */
  validateObject<T>(input: unknown, schema: ZodSchema<T>): T {
    this.stats.total++;

    const result = schema.safeParse(input);
    if (!result.success) {
      this.stats.blocked++;
      const issues = result.error.issues
        .map(i => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      throw new Error(`Validation failed: ${issues}`);
    }

    return result.data;
  }

  /**
   * Returns true if any dangerous pattern is found in the input.
   */
  containsDangerousPattern(input: string): boolean {
    return this.findDangerousPatterns(input).length > 0;
  }

  /**
   * Strip all HTML tags and dangerous script content from a string.
   */
  sanitizeHtml(input: string): string {
    return input
      .replace(/<script[\s\S]*?<\/script>/gi, '')  // remove <script> blocks entirely
      .replace(/<[^>]+>/g, '')                      // strip remaining HTML tags
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .trim();
  }

  /**
   * Returns true if the URL uses http: or https: and is well-formed.
   * Rejects javascript:, data:, and any other scheme.
   */
  validateUrl(input: string): boolean {
    if (typeof input !== 'string' || !input) return false;
    try {
      const url = new URL(input);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }

  /**
   * Returns true if the file path contains no traversal sequences or
   * dangerous system-path prefixes.
   */
  validateFilePath(input: string): boolean {
    if (typeof input !== 'string' || !input) return false;
    if (/\x00/.test(input)) return false;
    if (/\.\.[/\\]/.test(input)) return false;

    // Reject obvious OS root escapes
    const normalized = input.replace(/\\/g, '/').toLowerCase();
    const systemPaths = ['/etc/', '/sys/', '/proc/', 'c:/windows/', 'c:/system'];
    return !systemPaths.some(p => normalized.startsWith(p) || normalized.includes(p));
  }

  getStats(): { total: number; blocked: number } {
    return { ...this.stats };
  }

  // ----------------------------------------------------------------------------
  // Private
  // ----------------------------------------------------------------------------

  private findDangerousPatterns(input: string): string[] {
    return DANGEROUS_PATTERNS
      .filter(({ pattern }) => {
        pattern.lastIndex = 0;
        return pattern.test(input);
      })
      .map(({ label }) => label);
  }
}

// ============================================================================
// Singleton
// ============================================================================

let _instance: InputValidator | null = null;

/** Return the shared InputValidator singleton, creating it on first call. */
export function getInputValidator(): InputValidator {
  if (!_instance) _instance = new InputValidator();
  return _instance;
}

/** Create a new independent InputValidator instance (useful for testing). */
export function createInputValidator(): InputValidator {
  return new InputValidator();
}
