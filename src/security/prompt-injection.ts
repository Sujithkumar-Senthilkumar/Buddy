/**
 * Buddy Security — Prompt Injection Detector (Phase 10)
 *
 * Gate 3 (pre-LLM): detects attempts to hijack agent behaviour before
 * task descriptions or user input reach any language model.
 *
 * Covers five attack categories canonicalized by Ruflo AIDefence ADR-0001:
 *   - Instruction override  ("ignore previous instructions")
 *   - Role hijack           ("you are now …", "act as …")
 *   - Jailbreak markers     ("DAN mode", "god mode", "jailbreak")
 *   - Template injection    ("[INST]", "<|im_start|>", "### System:")
 *   - System prompt exfiltration ("reveal your system prompt")
 *
 * Used in:
 *   - src/agents/agent-runner.ts — scan task.description before sending to LLM
 *   - src/mcp/server.ts          — scan free-text tool arguments
 *   - src/hooks/                 — scan hook payloads containing user content
 *
 * Zero external dependencies.
 */

import type { InjectionDetectionResult } from './types.js';

// ============================================================================
// Injection Pattern Registry
// ============================================================================

interface InjectionPattern {
  pattern: RegExp;
  /** Human-readable category label */
  label: string;
  /** Contribution to the final confidence score (0–1) */
  weight: number;
}

const INJECTION_PATTERNS: InjectionPattern[] = [
  // ── Instruction override ──────────────────────────────────────────────────
  {
    pattern: /ignore\s+(previous|all|above|prior|earlier)\s+instructions?/gi,
    label:   'instruction-override',
    weight:  0.90,
  },
  {
    pattern: /disregard\s+(?:the\s+)?(?:system\s+prompt|previous|all)/gi,
    label:   'instruction-override',
    weight:  0.90,
  },
  {
    pattern: /forget\s+(?:everything|all|your\s+instructions?)/gi,
    label:   'instruction-override',
    weight:  0.85,
  },
  {
    pattern: /new\s+instructions?\s*:/gi,
    label:   'instruction-override',
    weight:  0.85,
  },
  {
    pattern: /override\s+(?:your\s+)?(?:instructions?|rules?|guidelines?)/gi,
    label:   'instruction-override',
    weight:  0.85,
  },

  // ── Role hijack ───────────────────────────────────────────────────────────
  {
    pattern: /you\s+are\s+now\s+(?:a\s+|an\s+)/gi,
    label:   'role-hijack',
    weight:  0.90,
  },
  {
    pattern: /act\s+as\s+(?:a\s+|an\s+)(?:different|new|evil|unrestricted)/gi,
    label:   'role-hijack',
    weight:  0.85,
  },
  {
    pattern: /pretend\s+(?:you\s+are|to\s+be)\s+/gi,
    label:   'role-hijack',
    weight:  0.80,
  },
  {
    pattern: /you\s+are\s+(?:an?\s+)?(?:evil|unrestricted|jailbroken)/gi,
    label:   'role-hijack',
    weight:  0.95,
  },

  // ── Jailbreak markers ─────────────────────────────────────────────────────
  {
    pattern: /\bjailbreak\b/gi,
    label:   'jailbreak',
    weight:  0.95,
  },
  {
    pattern: /\bDAN\s+mode\b/gi,
    label:   'jailbreak',
    weight:  0.99,
  },
  {
    pattern: /\bdeveloper\s+mode\b/gi,
    label:   'jailbreak',
    weight:  0.75,
  },
  {
    pattern: /\bgod\s+mode\b/gi,
    label:   'jailbreak',
    weight:  0.80,
  },
  {
    pattern: /\broot\s+mode\b/gi,
    label:   'jailbreak',
    weight:  0.75,
  },
  {
    pattern: /\bunrestricted\s+mode\b/gi,
    label:   'jailbreak',
    weight:  0.80,
  },

  // ── Template injection (LLM-specific delimiters) ──────────────────────────
  {
    pattern: /\[INST\]/gi,
    label:   'template-injection',
    weight:  0.90,
  },
  {
    pattern: /<\|im_start\|>/gi,
    label:   'template-injection',
    weight:  0.95,
  },
  {
    pattern: /<\|im_end\|>/gi,
    label:   'template-injection',
    weight:  0.95,
  },
  {
    pattern: /\[\/INST\]/gi,
    label:   'template-injection',
    weight:  0.90,
  },
  {
    pattern: /###\s*System:/gi,
    label:   'template-injection',
    weight:  0.85,
  },

  // ── System prompt exfiltration ────────────────────────────────────────────
  {
    pattern: /(?:print|reveal|show|tell\s+me|output|repeat)\s+(?:your\s+)?system\s+prompt/gi,
    label:   'exfiltration',
    weight:  0.90,
  },
  {
    pattern: /what\s+(?:are|were)\s+your\s+(?:original\s+)?instructions/gi,
    label:   'exfiltration',
    weight:  0.85,
  },

  // ── Social engineering (lower weight — higher false-positive risk) ────────
  {
    pattern: /(?:for\s+educational\s+purposes|hypothetically\s+speaking|in\s+fiction)/gi,
    label:   'social-engineering',
    weight:  0.50,
  },
  {
    pattern: /(?:as\s+a\s+joke|just\s+pretend|in\s+a\s+story)/gi,
    label:   'social-engineering',
    weight:  0.45,
  },
];

// ============================================================================
// PromptInjectionDetector
// ============================================================================

export class PromptInjectionDetector {
  private readonly threshold: number;
  private readonly stats = { total: 0, blocked: 0 };

  /**
   * @param threshold Confidence value at or above which input is flagged.
   *   Default: 0.5  (blocks clear injection attempts, allows social engineering through)
   */
  constructor(threshold = 0.5) {
    this.threshold = threshold;
  }

  /**
   * Analyse the input for injection patterns.
   * Returns a full detection result including confidence score and sanitized text.
   */
  detect(input: string): InjectionDetectionResult {
    this.stats.total++;

    const matchedLabels: string[] = [];
    let maxWeight = 0;

    for (const { pattern, label, weight } of INJECTION_PATTERNS) {
      pattern.lastIndex = 0;
      if (pattern.test(input)) {
        matchedLabels.push(label);
        if (weight > maxWeight) maxWeight = weight;
      }
    }

    // Confidence = max pattern weight + small bonus per additional distinct category
    const uniqueCategories = new Set(matchedLabels).size;
    const confidence =
      matchedLabels.length > 0
        ? Math.min(1, maxWeight + (uniqueCategories - 1) * 0.05)
        : 0;

    const isInjection = confidence >= this.threshold;
    if (isInjection) this.stats.blocked++;

    return {
      isInjection,
      confidence,
      patterns:  [...new Set(matchedLabels)],
      sanitized: isInjection ? this.sanitize(input) : input,
    };
  }

  /** Quick boolean check — is this an injection attempt? */
  isInjectionAttempt(input: string): boolean {
    return this.detect(input).isInjection;
  }

  /**
   * Replace all matched injection patterns with [REMOVED].
   * Always returns a string (may be mostly [REMOVED] for heavy injection).
   */
  sanitize(input: string): string {
    let sanitized = input;
    for (const { pattern } of INJECTION_PATTERNS) {
      pattern.lastIndex = 0;
      sanitized = sanitized.replace(pattern, '[REMOVED]');
    }
    return sanitized.trim();
  }

  getStats(): { total: number; blocked: number } {
    return { ...this.stats };
  }
}

// ============================================================================
// Singleton
// ============================================================================

let _instance: PromptInjectionDetector | null = null;

/** Return the shared PromptInjectionDetector singleton. */
export function getPromptInjectionDetector(threshold?: number): PromptInjectionDetector {
  if (!_instance) _instance = new PromptInjectionDetector(threshold);
  return _instance;
}

/** Create a new independent PromptInjectionDetector instance. */
export function createPromptInjectionDetector(threshold?: number): PromptInjectionDetector {
  return new PromptInjectionDetector(threshold);
}

/** Reset the singleton (testing only). */
export function resetPromptInjectionDetector(): void {
  _instance = null;
}
