/**
 * Buddy Security — Public API (Phase 10)
 *
 * Single import point for all Phase 10 consumers across the codebase.
 *
 * ── 3-Gate Pattern (canonicalized from Ruflo AIDefence ADR-0001) ──────────
 *
 *  Gate 1 — Pre-storage PII gate:
 *    import { getPIIDetector } from '../security/index.js'
 *    const safe = getPIIDetector().redact(memory.content)
 *    // → before any write to SQLite / LanceDB (Phase 6)
 *
 *  Gate 2 — Sanitization gate:
 *    import { getInputValidator } from '../security/index.js'
 *    const value = getInputValidator().validateString(rawInput)
 *    // → at every MCP server boundary (Phase 1) and tool handler (Phase 2)
 *
 *  Gate 3 — Prompt-injection gate:
 *    import { getPromptInjectionDetector } from '../security/index.js'
 *    const result = getPromptInjectionDetector().detect(task.description)
 *    if (result.isInjection) throw new Error('Injection attempt blocked')
 *    // → before sending any task description to an LLM (Phase 4)
 *
 * ─────────────────────────────────────────────────────────────────────────
 */

// ── Gate 2: Input validation ──────────────────────────────────────────────
export {
  InputValidator,
  getInputValidator,
  createInputValidator,
} from './input-validator.js';

// ── Path traversal prevention ─────────────────────────────────────────────
export {
  PathValidator,
  getPathValidator,
  createPathValidator,
  resetPathValidator,
} from './path-validator.js';

// ── Gate 1: PII detection + redaction ────────────────────────────────────
export {
  PIIDetector,
  getPIIDetector,
  createPIIDetector,
  resetPIIDetector,
} from './pii-detector.js';

// ── Gate 3: Prompt injection detection ───────────────────────────────────
export {
  PromptInjectionDetector,
  getPromptInjectionDetector,
  createPromptInjectionDetector,
  resetPromptInjectionDetector,
} from './prompt-injection.js';

// ── Static CVE pattern scanning + npm audit wrapper ───────────────────────
export {
  CVERemediation,
  getCVERemediation,
  createCVERemediation,
} from './cve-remediation.js';

// ── Safe command execution (whitelist + no-shell + env sanitization) ──────
export {
  SafeExecutor,
  getSafeExecutor,
  createSafeExecutor,
  resetSafeExecutor,
  DEFAULT_ALLOWED_COMMANDS,
} from './safe-executor.js';

// ── AES-256-GCM encryption, SHA-256 hash, Ed25519 signing ────────────────
export {
  Encryption,
  getEncryption,
  createEncryption,
} from './encryption.js';

// ── All shared types ──────────────────────────────────────────────────────
export type {
  StringValidationOptions,
  ValidationResult,
  PathValidationResult,
  PIIType,
  PIIFinding,
  PIIDetectionResult,
  RedactOptions,
  InjectionDetectionResult,
  CVESeverity,
  CVEPattern,
  CVEFinding,
  DependencyVulnerability,
  ExecOptions,
  ExecResult,
  EncryptedData,
  KeyPair,
  SecurityStats,
} from './types.js';
