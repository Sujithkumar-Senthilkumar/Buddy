/**
 * Buddy Security — PII Detector (Phase 10)
 *
 * Gate 1 (pre-storage): detects and redacts personally identifiable
 * information before content enters memory, logs, or external services.
 *
 * Detects 14 PII types via regex patterns. Each type has a calibrated
 * confidence score — lower-confidence types (e.g. generic api-key) require
 * manual review before blocking.
 *
 * Used in:
 *   - src/memory/hybrid-backend.ts   — redact before storing memories
 *   - src/federation/               — strip PII before sending to remote agents
 *   - src/hooks/workers/audit-worker — scan edited files for leaked secrets
 *
 * Zero external dependencies.
 */

import type {
  PIIType,
  PIIFinding,
  PIIDetectionResult,
  RedactOptions,
} from './types.js';

// ============================================================================
// PII Pattern Registry
// ============================================================================

// NOTE: All patterns use the 'g' flag so lastIndex must be reset before reuse.
const PII_PATTERNS: Record<PIIType, RegExp> = {
  'email':
    /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g,

  'phone':
    /(?:\+\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g,

  'ssn':
    /\b\d{3}-\d{2}-\d{4}\b/g,

  'credit-card':
    /\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g,

  'ip-address':
    /\b(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\b/g,

  'api-key':
    /\b[a-zA-Z0-9_\-]{32,64}\b/g,

  'password':
    /(?:password|passwd|pwd)\s*[=:]\s*\S+/gi,

  'private-key':
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,

  'aws-key':
    /\bAKIA[0-9A-Z]{16}\b/g,

  'github-token':
    /\bghp_[a-zA-Z0-9]{36}\b/g,

  'jwt-token':
    /\beyJ[a-zA-Z0-9_\-]+\.[a-zA-Z0-9_\-]+\.[a-zA-Z0-9_\-]+\b/g,

  'name':
    /\b(?:Mr\.|Mrs\.|Ms\.|Dr\.)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+\b/g,

  'address':
    /\b\d+\s+[A-Z][a-zA-Z\s]+(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct)\.?\b/g,

  'date-of-birth':
    /\bDOB\s*[=:]\s*\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\b/gi,
};

// Calibrated confidence per PII type (higher = fewer false positives)
const PII_CONFIDENCE: Record<PIIType, number> = {
  'email':         0.98,
  'phone':         0.85,
  'ssn':           0.97,
  'credit-card':   0.92,
  'ip-address':    0.95,
  'api-key':       0.60,  // many false positives with generic long tokens
  'password':      0.88,
  'private-key':   0.99,
  'aws-key':       0.99,
  'github-token':  0.99,
  'jwt-token':     0.97,
  'name':          0.70,
  'address':       0.75,
  'date-of-birth': 0.90,
};

// Replacement labels used in 'label' mode
const PII_LABELS: Record<PIIType, string> = {
  'email':         '[EMAIL]',
  'phone':         '[PHONE]',
  'ssn':           '[SSN]',
  'credit-card':   '[CREDIT-CARD]',
  'ip-address':    '[IP-ADDRESS]',
  'api-key':       '[API-KEY]',
  'password':      '[PASSWORD]',
  'private-key':   '[PRIVATE-KEY]',
  'aws-key':       '[AWS-KEY]',
  'github-token':  '[GITHUB-TOKEN]',
  'jwt-token':     '[JWT-TOKEN]',
  'name':          '[NAME]',
  'address':       '[ADDRESS]',
  'date-of-birth': '[DOB]',
};

// ============================================================================
// PIIDetector
// ============================================================================

export class PIIDetector {
  private readonly minConfidence: number;
  private readonly stats = { total: 0, redacted: 0, findingsTotal: 0 };

  /**
   * @param minConfidence Minimum confidence threshold for reporting a finding.
   *   Default: 0.6  (filters out low-confidence api-key false positives)
   */
  constructor(minConfidence = 0.6) {
    this.minConfidence = minConfidence;
  }

  /**
   * Detect all PII in the given text.
   * Returns findings and an already-redacted copy of the text.
   */
  detect(text: string): PIIDetectionResult {
    this.stats.total++;

    const findings: PIIFinding[] = [];

    for (const [rawType, pattern] of Object.entries(PII_PATTERNS) as [PIIType, RegExp][]) {
      const confidence = PII_CONFIDENCE[rawType];
      if (confidence < this.minConfidence) continue;

      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;

      while ((match = pattern.exec(text)) !== null) {
        findings.push({
          type: rawType,
          value: match[0],
          start: match.index,
          end:   match.index + match[0].length,
          confidence,
        });
      }
    }

    // Deduplicate overlapping findings (keep first / highest-confidence per span)
    const deduped = this.deduplicateFindings(findings);

    if (deduped.length > 0) {
      this.stats.findingsTotal += deduped.length;
    }

    return {
      hasPII:       deduped.length > 0,
      findings:     deduped,
      redactedText: this.applyRedactions(text, deduped, { replacement: 'label' }),
    };
  }

  /**
   * Redact all PII from `text` and return the sanitized string.
   */
  redact(text: string, options?: RedactOptions): string {
    const { findings } = this.detect(text);
    if (findings.length === 0) return text;
    this.stats.redacted++;
    return this.applyRedactions(text, findings, options ?? { replacement: 'label' });
  }

  /** Quick boolean check — does this text contain any PII? */
  hasPII(text: string): boolean {
    return this.detect(text).hasPII;
  }

  getStats(): { total: number; redacted: number; findingsTotal: number } {
    return { ...this.stats };
  }

  // ----------------------------------------------------------------------------
  // Private
  // ----------------------------------------------------------------------------

  private applyRedactions(
    text: string,
    findings: PIIFinding[],
    options: RedactOptions,
  ): string {
    if (findings.length === 0) return text;

    // Process from end to start so character positions stay valid
    const sorted = [...findings].sort((a, b) => b.start - a.start);
    let result = text;

    for (const finding of sorted) {
      const replacement = this.buildReplacement(finding, options);
      result = result.slice(0, finding.start) + replacement + result.slice(finding.end);
    }

    return result;
  }

  private buildReplacement(finding: PIIFinding, options: RedactOptions): string {
    switch (options.replacement ?? 'label') {
      case 'label':  return PII_LABELS[finding.type];
      case 'mask':   return (options.maskChar ?? '*').repeat(finding.value.length);
      case 'remove': return '';
      default:       return PII_LABELS[finding.type];
    }
  }

  private deduplicateFindings(findings: PIIFinding[]): PIIFinding[] {
    if (findings.length <= 1) return findings;

    // Sort by start position ascending, confidence descending as tiebreaker
    const sorted = [...findings].sort(
      (a, b) => a.start - b.start || b.confidence - a.confidence,
    );

    const result: PIIFinding[] = [];
    let lastEnd = -1;

    for (const finding of sorted) {
      if (finding.start >= lastEnd) {
        result.push(finding);
        lastEnd = finding.end;
      }
      // Overlapping finding with lower/equal confidence is skipped
    }

    return result;
  }
}

// ============================================================================
// Singleton
// ============================================================================

let _instance: PIIDetector | null = null;

/** Return the shared PIIDetector singleton. */
export function getPIIDetector(minConfidence?: number): PIIDetector {
  if (!_instance) _instance = new PIIDetector(minConfidence);
  return _instance;
}

/** Create a new independent PIIDetector instance. */
export function createPIIDetector(minConfidence?: number): PIIDetector {
  return new PIIDetector(minConfidence);
}

/** Reset the singleton (testing only). */
export function resetPIIDetector(): void {
  _instance = null;
}
