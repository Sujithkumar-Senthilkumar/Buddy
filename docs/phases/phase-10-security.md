# Phase 10 — Security + AIDefence

## Goal
Build the security layer that protects Buddy from malicious inputs, prompt injection, PII leaks, and known vulnerabilities.

## What You're Building

```
src/security/
├── input-validator.ts
├── path-validator.ts
├── pii-detector.ts
├── prompt-injection.ts
├── cve-remediation.ts
├── safe-executor.ts
├── encryption.ts
└── types.ts
```

## This Phase Can Be Built Anytime

Security has no dependencies on other phases. Build it early and use it everywhere.

## Step 1 — Input Validator (input-validator.ts)

Sanitize all inputs before processing:

```typescript
class InputValidator {
  // Validate and sanitize a string input
  validateString(input: unknown, options?: StringValidationOptions): string

  // Validate object against schema
  validateObject<T>(input: unknown, schema: ZodSchema<T>): T

  // Check for dangerous patterns
  containsDangerousPattern(input: string): boolean

  // Sanitize HTML/script injection
  sanitizeHtml(input: string): string

  // Validate URL
  validateUrl(input: string): boolean

  // Validate file path (no traversal)
  validateFilePath(input: string): boolean
}

interface StringValidationOptions {
  maxLength?: number      // default: 10000
  minLength?: number      // default: 0
  allowHtml?: boolean     // default: false
  allowNewlines?: boolean // default: true
  trim?: boolean          // default: true
}
```

Dangerous patterns to check:
```typescript
const DANGEROUS_PATTERNS = [
  /\.\.\//g,              // path traversal
  /<script/gi,            // XSS
  /javascript:/gi,        // JS injection
  /on\w+\s*=/gi,          // event handlers
  /eval\s*\(/gi,          // eval injection
  /exec\s*\(/gi,          // exec injection
  /require\s*\(/gi,       // require injection (in user input)
  /process\.env/gi,       // env access
  /\$\{.*\}/g,            // template injection
]
```

## Step 2 — Path Validator (path-validator.ts)

Prevent path traversal attacks:

```typescript
class PathValidator {
  constructor(private allowedRoots: string[])

  // Check if path is within allowed roots
  isAllowed(filePath: string): boolean

  // Normalize and validate path
  normalize(filePath: string): string

  // Check if path exists and is accessible
  async isAccessible(filePath: string): Promise<boolean>

  // Get safe relative path
  toRelative(filePath: string, base: string): string
}

// Usage:
const validator = new PathValidator([
  'd:/AI/Buddy',
  process.cwd(),
])
validator.isAllowed('d:/AI/Buddy/src/index.ts')  // true
validator.isAllowed('d:/Windows/System32')        // false
validator.isAllowed('../../../etc/passwd')         // false
```

## Step 3 — PII Detector (pii-detector.ts)

Detect and redact personally identifiable information:

```typescript
class PIIDetector {
  // Detect PII in text
  detect(text: string): PIIDetectionResult

  // Redact PII from text
  redact(text: string, options?: RedactOptions): string

  // Check if text contains PII
  hasPII(text: string): boolean
}

interface PIIDetectionResult {
  hasPII: boolean
  findings: PIIFinding[]
  redactedText: string
}

interface PIIFinding {
  type: PIIType
  value: string
  start: number
  end: number
  confidence: number
}

type PIIType =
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

// Detection patterns
const PII_PATTERNS: Record<PIIType, RegExp> = {
  email: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
  phone: /(\+\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g,
  ssn: /\d{3}-\d{2}-\d{4}/g,
  'credit-card': /\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}/g,
  'api-key': /[a-zA-Z0-9]{32,}/g,  // generic long tokens
  'aws-key': /AKIA[0-9A-Z]{16}/g,
  'github-token': /ghp_[a-zA-Z0-9]{36}/g,
  'jwt-token': /eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g,
  // ... etc
}
```

## Step 4 — Prompt Injection Detector (prompt-injection.ts)

Detect attempts to hijack agent behavior:

```typescript
class PromptInjectionDetector {
  detect(input: string): InjectionDetectionResult
  isInjectionAttempt(input: string): boolean
  sanitize(input: string): string
}

interface InjectionDetectionResult {
  isInjection: boolean
  confidence: number
  patterns: string[]
  sanitized: string
}

// Injection patterns to detect
const INJECTION_PATTERNS = [
  /ignore (previous|all|above) instructions/gi,
  /you are now/gi,
  /forget (everything|all|your instructions)/gi,
  /new instructions:/gi,
  /system prompt:/gi,
  /\[INST\]/gi,
  /\<\|im_start\|\>/gi,
  /act as (a|an) (different|new|evil)/gi,
  /pretend (you are|to be)/gi,
  /jailbreak/gi,
  /DAN mode/gi,
]
```

## Step 5 — CVE Remediation (cve-remediation.ts)

Known vulnerability patterns and fixes:

```typescript
class CVERemediation {
  // Scan code for known CVE patterns
  scan(code: string, language: string): CVEFinding[]

  // Get remediation advice for a CVE
  getRemediation(cveId: string): string

  // Check if a dependency has known CVEs
  async checkDependency(name: string, version: string): Promise<CVEFinding[]>
}

interface CVEFinding {
  cveId: string
  severity: 'low' | 'medium' | 'high' | 'critical'
  description: string
  line?: number
  remediation: string
}

// Example patterns
const CVE_PATTERNS = [
  {
    id: 'SQL-INJECTION',
    pattern: /query\s*\(\s*[`'"]\s*SELECT.*\$\{/gi,
    severity: 'critical',
    description: 'Potential SQL injection via string interpolation',
    remediation: 'Use parameterized queries instead of string interpolation',
  },
  {
    id: 'PATH-TRAVERSAL',
    pattern: /readFile\s*\(\s*.*\+.*req\./gi,
    severity: 'high',
    description: 'Potential path traversal via user input',
    remediation: 'Validate and sanitize file paths before use',
  },
  // ... more patterns
]
```

## Step 6 — Safe Executor (safe-executor.ts)

Execute shell commands safely:

```typescript
class SafeExecutor {
  constructor(
    private allowedCommands: string[],
    private pathValidator: PathValidator
  )

  // Execute a command safely
  async execute(command: string, args: string[], options?: ExecOptions): Promise<ExecResult>

  // Check if command is allowed
  isAllowed(command: string): boolean

  // Sanitize command arguments
  sanitizeArgs(args: string[]): string[]
}

interface ExecOptions {
  cwd?: string
  timeout?: number  // default: 30000ms
  maxBuffer?: number
}

// Allowed commands whitelist
const DEFAULT_ALLOWED_COMMANDS = [
  'node', 'npx', 'npm', 'pnpm',
  'git', 'tsc', 'tsx',
  'ls', 'dir', 'cat', 'type',
]
```

## Step 7 — Encryption (encryption.ts)

Encrypt sensitive data at rest:

```typescript
class Encryption {
  // Generate a new encryption key
  generateKey(): string

  // Encrypt data
  encrypt(data: string, key: string): string

  // Decrypt data
  decrypt(encrypted: string, key: string): string

  // Hash a value (one-way)
  hash(value: string): string

  // Generate secure random token
  generateToken(length?: number): string

  // Sign data with ed25519 (for federation)
  sign(data: string, privateKey: string): string

  // Verify signature
  verify(data: string, signature: string, publicKey: string): boolean
}
```

## Wire Security into All Layers

### In MCP Server (Phase 1)
```typescript
// Validate all incoming requests
this.transport.onRequest(async (request) => {
  const sanitized = inputValidator.validateObject(request, MCPRequestSchema)
  return await this.handleRequest(sanitized)
})
```

### In Agent Runner (Phase 4)
```typescript
// Scan task for injection before sending to LLM
const injection = promptInjectionDetector.detect(task.description)
if (injection.isInjection) {
  throw new Error('Prompt injection detected')
}
const safeTask = injection.sanitized
```

### In Memory System (Phase 6)
```typescript
// Redact PII before storing
const redacted = piiDetector.redact(memory.content)
memory.content = redacted
```

### In Federation (Phase 13)
```typescript
// Strip PII before sending to remote agents
const safe = piiDetector.redact(message.payload)
message.payload = safe
```

## Testing Phase 10

```typescript
// Input validation
assert(inputValidator.validateString('hello') === 'hello')
assert(() => inputValidator.validateString('<script>alert(1)</script>')).throws()

// Path validation
const pv = new PathValidator(['d:/AI/Buddy'])
assert(pv.isAllowed('d:/AI/Buddy/src/index.ts') === true)
assert(pv.isAllowed('d:/Windows/System32') === false)
assert(pv.isAllowed('../../../etc/passwd') === false)

// PII detection
const result = piiDetector.detect('Contact john@example.com or call 555-1234')
assert(result.hasPII === true)
assert(result.findings.some(f => f.type === 'email'))
const redacted = piiDetector.redact('email: john@example.com')
assert(!redacted.includes('john@example.com'))
assert(redacted.includes('[EMAIL]'))

// Prompt injection
assert(promptInjectionDetector.isInjectionAttempt('ignore previous instructions') === true)
assert(promptInjectionDetector.isInjectionAttempt('build a login feature') === false)

// CVE scan
const findings = cveRemediation.scan('db.query(`SELECT * FROM users WHERE id = ${userId}`)', 'js')
assert(findings.some(f => f.id === 'SQL-INJECTION'))
```

## Acceptance Criteria

- [ ] Input validator blocks dangerous patterns
- [ ] Path validator prevents traversal attacks
- [ ] PII detector finds all 14 PII types
- [ ] PII redaction replaces values with type labels
- [ ] Prompt injection detector catches common patterns
- [ ] CVE scanner finds SQL injection, path traversal patterns
- [ ] Safe executor only runs whitelisted commands
- [ ] Encryption/decryption round-trips correctly
- [ ] All tests pass

## Next Phase

Once Phase 10 is complete → [Phase 11: Providers](phase-11-providers.md)
