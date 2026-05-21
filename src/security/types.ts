/**
 * Buddy Security — Shared Types (Phase 10)
 *
 * All types used across the security layer:
 *   InputValidator, PathValidator, PIIDetector,
 *   PromptInjectionDetector, CVERemediation,
 *   SafeExecutor, Encryption
 */

// ============================================================================
// Input Validation
// ============================================================================

export interface StringValidationOptions {
  /** Maximum allowed length. Default: 10000 */
  maxLength?: number;
  /** Minimum required length. Default: 0 */
  minLength?: number;
  /** Allow HTML tags and script content. Default: false */
  allowHtml?: boolean;
  /** Allow newline characters. Default: true */
  allowNewlines?: boolean;
  /** Trim whitespace before validating. Default: true */
  trim?: boolean;
}

export interface ValidationResult {
  valid: boolean;
  value: string;
  errors: string[];
}

// ============================================================================
// Path Validation
// ============================================================================

export interface PathValidationResult {
  valid: boolean;
  normalizedPath: string;
  reason?: string;
}

// ============================================================================
// PII Detection
// ============================================================================

export type PIIType =
  | 'email'
  | 'phone'
  | 'ssn'
  | 'credit-card'
  | 'ip-address'
  | 'api-key'
  | 'password'
  | 'private-key'
  | 'aws-key'
  | 'github-token'
  | 'jwt-token'
  | 'name'
  | 'address'
  | 'date-of-birth';

export interface PIIFinding {
  type: PIIType;
  value: string;
  start: number;
  end: number;
  confidence: number;
}

export interface PIIDetectionResult {
  hasPII: boolean;
  findings: PIIFinding[];
  redactedText: string;
}

export interface RedactOptions {
  /** How to replace found PII. Default: 'label' */
  replacement?: 'label' | 'mask' | 'remove';
  /** Character used when replacement is 'mask'. Default: '*' */
  maskChar?: string;
}

// ============================================================================
// Prompt Injection
// ============================================================================

export interface InjectionDetectionResult {
  isInjection: boolean;
  /** Confidence score from 0 (clean) to 1 (definite injection) */
  confidence: number;
  /** Labels of matched injection pattern categories */
  patterns: string[];
  /** Input with injection patterns replaced by [REMOVED] */
  sanitized: string;
}

// ============================================================================
// CVE Remediation
// ============================================================================

export type CVESeverity = 'low' | 'medium' | 'high' | 'critical';

export interface CVEPattern {
  id: string;
  pattern: RegExp;
  severity: CVESeverity;
  description: string;
  remediation: string;
}

export interface CVEFinding {
  cveId: string;
  severity: CVESeverity;
  description: string;
  /** 1-based line number in the scanned source */
  line?: number;
  /** 1-based column number */
  column?: number;
  remediation: string;
  /** The matched source snippet (truncated to 100 chars) */
  snippet?: string;
}

export interface DependencyVulnerability {
  name: string;
  version: string;
  severity: CVESeverity;
  cveId?: string;
  description: string;
  remediation: string;
}

// ============================================================================
// Safe Executor
// ============================================================================

export interface ExecOptions {
  /** Working directory for the command. Default: process.cwd() */
  cwd?: string;
  /** Timeout in milliseconds. Default: 30000 */
  timeout?: number;
  /** Max output buffer in bytes. Default: 10 MB */
  maxBuffer?: number;
  /** Additional environment variables (loader-hijack vars are always blocked) */
  env?: Record<string, string>;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** true if the process was killed due to timeout */
  timedOut: boolean;
}

// ============================================================================
// Encryption
// ============================================================================

export interface EncryptedData {
  /** AES-GCM initialisation vector — 24-char hex (12 bytes) */
  iv: string;
  /** AES-GCM authentication tag — 32-char hex (16 bytes) */
  tag: string;
  /** Ciphertext — hex */
  data: string;
  /** Schema version for forward compatibility */
  version: number;
}

export interface KeyPair {
  /** Hex-encoded DER public key (spki format) */
  publicKey: string;
  /** Hex-encoded DER private key (pkcs8 format) */
  privateKey: string;
}

// ============================================================================
// Aggregate Stats
// ============================================================================

export interface SecurityStats {
  inputValidations: { total: number; blocked: number };
  pathValidations: { total: number; blocked: number };
  piiDetections: { total: number; redacted: number; findingsTotal: number };
  injectionChecks: { total: number; blocked: number };
  cveScans: { total: number; findings: number };
  executions: { total: number; blocked: number };
}
