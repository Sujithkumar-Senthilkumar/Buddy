/**
 * Buddy Router — Pattern Matcher
 *
 * Keyword + regex pattern matching to determine which agent(s) should
 * handle a task, and whether it requires a swarm.
 *
 * Inspired by Ruflo's COMPLEXITY_INDICATORS + AGENT_CAPABILITIES pattern.
 */

import type { AgentType, TaskType, SwarmTopology } from './types.js';

// ============================================================================
// Agent Keyword Maps
// ============================================================================

/**
 * Keywords that signal a particular agent type.
 * Sorted roughly by specificity — more specific phrases first.
 */
export const AGENT_KEYWORDS: Record<AgentType, string[]> = {
  security: [
    'security', 'vulnerability', 'vulnerabilities', 'cve', 'injection',
    'xss', 'csrf', 'sqli', 'owasp', 'pentest', 'pen test', 'exploit',
    'threat', 'attack', 'sanitize', 'sanitise', 'privilege', 'escalation',
    'authentication bypass', 'authorization bypass', 'secret', 'credential',
    'encrypt', 'decrypt', 'hash', 'salt', 'jwt', 'oauth', 'rbac',
  ],
  architect: [
    'design', 'architect', 'architecture', 'structure', 'plan', 'planning',
    'system design', 'adr', 'trade-off', 'tradeoff', 'diagram',
    'scalab', 'microservice', 'monolith', 'event-driven', 'domain model',
    'ddd', 'domain driven', 'bounded context', 'schema design', 'data model',
  ],
  devops: [
    'deploy', 'deployment', 'docker', 'container', 'kubernetes', 'k8s',
    'ci', 'cd', 'pipeline', 'github actions', 'gitlab ci', 'infrastructure',
    'terraform', 'ansible', 'helm', 'aws', 'gcp', 'azure', 'cloud',
    'monitoring', 'observability', 'prometheus', 'grafana', 'logging',
    'nginx', 'load balanc', 'ssl', 'certificate',
  ],
  tester: [
    'test', 'tests', 'testing', 'spec', 'coverage', 'unit test',
    'integration test', 'e2e', 'end-to-end', 'assertion', 'mock',
    'stub', 'fixture', 'vitest', 'jest', 'mocha', 'cypress', 'playwright',
    'test suite', 'test case', 'edge case', 'regression',
  ],
  reviewer: [
    'review', 'code review', 'audit', 'check quality', 'validate',
    'quality check', 'best practice', 'improvement', 'feedback',
    'smell', 'refactor suggestion', 'code smell',
  ],
  frontend: [
    'ui', 'frontend', 'front-end', 'component', 'react', 'vue', 'angular',
    'svelte', 'css', 'scss', 'tailwind', 'style', 'layout', 'responsive',
    'accessibility', 'a11y', 'html', 'dom', 'animation', 'modal', 'button',
    'form', 'page', 'landing', 'dashboard', 'sidebar', 'navbar',
  ],
  backend: [
    'api', 'endpoint', 'rest', 'graphql', 'grpc', 'server', 'backend',
    'back-end', 'database', 'db', 'sql', 'query', 'migration', 'orm',
    'model', 'controller', 'service', 'repository', 'prisma', 'drizzle',
    'express', 'fastify', 'hono', 'koa', 'nest', 'middleware', 'route',
    'auth', 'session', 'cookie', 'webhook',
  ],
  researcher: [
    'research', 'investigate', 'explore', 'analyse', 'analyze', 'survey',
    'find out', 'look into', 'compare', 'benchmark', 'evaluate',
    'best approach', 'options for', 'alternatives',
  ],
  docs: [
    'document', 'docs', 'readme', 'comment', 'jsdoc', 'tsdoc',
    'changelog', 'explain', 'description', 'annotate', 'wiki',
    'api doc', 'openapi', 'swagger', 'storybook',
  ],
  coder: [
    'implement', 'create', 'build', 'write', 'add', 'fix', 'bug',
    'refactor', 'update', 'modify', 'change', 'extend', 'enhance',
    'feature', 'function', 'class', 'method', 'module', 'util', 'helper',
    'parse', 'transform', 'convert', 'generate', 'calculate', 'logic',
    'code', 'program',
  ],
  // orchestrator is the SPARC meta-agent; matched by high complexity or explicit /sparc
  orchestrator: [
    'sparc', 'full pipeline', 'end to end', 'end-to-end', 'full stack',
    'specification', 'pseudocode', 'completion report',
  ],
};

// ============================================================================
// Task Type Inference
// ============================================================================

const TASK_TYPE_KEYWORDS: Record<TaskType, string[]> = {
  security: ['security', 'vulnerability', 'cve', 'inject', 'exploit', 'pentest', 'owasp', 'threat', 'xss', 'csrf'],
  test:     ['test', 'spec', 'coverage', 'unit test', 'e2e', 'integration test', 'vitest', 'jest', 'mock'],
  review:   ['review', 'audit', 'check', 'validate', 'quality', 'feedback', 'code smell'],
  research: ['research', 'investigate', 'explore', 'analyze', 'analyse', 'compare', 'evaluate'],
  docs:     ['document', 'docs', 'readme', 'jsdoc', 'comment', 'explain', 'changelog', 'wiki'],
  deploy:   ['deploy', 'docker', 'ci', 'pipeline', 'kubernetes', 'infra', 'helm', 'terraform'],
  code:     ['implement', 'create', 'build', 'write', 'fix', 'refactor', 'feature', 'add', 'modify'],
  general:  [],
};

// ============================================================================
// Swarm Patterns — tasks that clearly need multiple agents
// ============================================================================

interface SwarmPattern {
  pattern: RegExp;
  agents: AgentType[];
  topology: SwarmTopology;
  reason: string;
}

/**
 * Implementation verb group — any word that means "make this thing".
 * Kept as a shared constant so all swarm patterns reuse it.
 *
 * This is the Phase 3 workaround for the synonym problem.
 * In Phase 7, @xenova/transformers embeddings will replace keyword matching
 * entirely — 'generate', 'scaffold', 'make', 'set up' will all cluster
 * naturally with 'build' in vector space without any list.
 */
export const IMPL_VERBS =
  'build|create|implement|write|generate|make|develop|scaffold|' +
  'set\\s+up|setup|code|add|produce|assemble|construct|spin\\s+up';

export const SWARM_PATTERNS: SwarmPattern[] = [
  // Implementation + test (handles: build/generate/make/scaffold ... with tests)
  {
    pattern: new RegExp(`\\b(${IMPL_VERBS}).{0,80}(with tests?|and tests?|including tests?|\\+\\s*tests?)\\b`, 'i'),
    agents: ['coder', 'tester'],
    topology: 'hierarchical',
    reason: 'implementation + test coverage pattern',
  },
  // Full feature / complete system
  {
    pattern: /\b(full|complete|entire)\s+(feature|system|app|application|module|service|component)\b/i,
    agents: ['coder', 'tester', 'reviewer'],
    topology: 'hierarchical',
    reason: 'full feature requires coder + tester + reviewer',
  },
  // Secure API / endpoint / auth
  {
    pattern: /\b(secure|security.?reviewed?|with\s+security)\s+(api|endpoint|service|auth|login|signup)\b/i,
    agents: ['coder', 'security'],
    topology: 'hierarchical',
    reason: 'secure implementation requires coder + security agent',
  },
  // Review + fix (any phrasing)
  {
    pattern: /\b(review\s+and\s+(fix|improve|update)|audit\s+and\s+(fix|remediat|address|update))\b/i,
    agents: ['reviewer', 'coder'],
    topology: 'hierarchical',
    reason: 'review then fix requires reviewer + coder',
  },
  // Deploy with tests
  {
    pattern: /\b(deploy|release|ship|publish).{0,60}(with tests?|and tests?|after tests?|once tests? pass)\b/i,
    agents: ['devops', 'tester'],
    topology: 'hierarchical',
    reason: 'deploy with test validation pattern',
  },
  // Full stack (any phrasing)
  {
    pattern: /\bfull.?stack\b|\b(frontend|ui|client).{0,30}(backend|server|api)\b|\b(backend|server|api).{0,30}(frontend|ui|client)\b/i,
    agents: ['frontend', 'backend', 'tester'],
    topology: 'mesh',
    reason: 'full-stack task needs frontend + backend + tester',
  },
  // Design + implementation
  {
    pattern: new RegExp(`\\b(design\\s+and\\s+(${IMPL_VERBS})|architect.{0,30}then.{0,30}(${IMPL_VERBS}))\\b`, 'i'),
    agents: ['architect', 'coder'],
    topology: 'hierarchical',
    reason: 'design + implementation pattern',
  },
  // Security audit + remediation
  {
    pattern: /\b(security\s+audit|vulnerability\s+(scan|assessment|check|review)).{0,60}(and\s+(fix|remediat|address|patch))\b/i,
    agents: ['security', 'coder'],
    topology: 'hierarchical',
    reason: 'audit + remediation requires security + coder',
  },
  // Implement + document (generate X with docs / write X and document it)
  {
    pattern: new RegExp(`\\b(${IMPL_VERBS}).{0,60}(with\\s+docs?|and\\s+document|with\\s+documentation|including\\s+docs?)\\b`, 'i'),
    agents: ['coder', 'docs'],
    topology: 'hierarchical',
    reason: 'implementation + documentation pattern',
  },
];

// ============================================================================
// Complexity Scoring (mirrors Ruflo's model-router concept)
// ============================================================================

const HIGH_COMPLEXITY_WORDS = [
  'architect', 'design', 'refactor', 'optimize', 'security', 'audit',
  'complex', 'distributed', 'concurrent', 'algorithm', 'system',
  'integration', 'performance', 'scale', 'migration', 'ddd',
];

const LOW_COMPLEXITY_WORDS = [
  'rename', 'typo', 'comment', 'format', 'lint', 'whitespace',
  'log', 'print', 'echo', 'add import', 'fix import',
];

export function computeComplexity(description: string): number {
  const lower = description.toLowerCase();
  let score = 0.5; // baseline

  for (const word of HIGH_COMPLEXITY_WORDS) {
    if (lower.includes(word)) score += 0.06;
  }
  for (const word of LOW_COMPLEXITY_WORDS) {
    if (lower.includes(word)) score -= 0.08;
  }

  // Length factor — longer descriptions tend to be more complex
  if (description.length > 200) score += 0.1;
  if (description.length > 400) score += 0.1;

  return Math.max(0.1, Math.min(1.0, score));
}

// ============================================================================
// PatternMatcher class
// ============================================================================

export class PatternMatcher {
  /**
   * Match a task description to one or more agent types.
   * Returns agents sorted by match score (descending).
   */
  matchAgents(description: string): AgentType[] {
    const lower = description.toLowerCase();
    const scores = new Map<AgentType, number>();

    for (const [agent, keywords] of Object.entries(AGENT_KEYWORDS) as [AgentType, string[]][]) {
      let score = 0;
      for (const kw of keywords) {
        if (lower.includes(kw)) {
          // Longer / more specific keywords get higher weight
          score += kw.length > 8 ? 2 : 1;
        }
      }
      if (score > 0) scores.set(agent, score);
    }

    if (scores.size === 0) {
      // Fallback: coder handles anything
      return ['coder'];
    }

    // Sort by score descending, return agent types
    return [...scores.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([agent]) => agent);
  }

  /**
   * Infer the TaskType from a description.
   */
  inferTaskType(description: string): TaskType {
    const lower = description.toLowerCase();
    let best: TaskType = 'general';
    let bestScore = 0;

    for (const [type, keywords] of Object.entries(TASK_TYPE_KEYWORDS) as [TaskType, string[]][]) {
      if (type === 'general') continue;
      let score = 0;
      for (const kw of keywords) {
        if (lower.includes(kw)) score += kw.length > 6 ? 2 : 1;
      }
      if (score > bestScore) {
        bestScore = score;
        best = type;
      }
    }

    return best;
  }

  /**
   * Check if a description matches any swarm pattern.
   * Returns the first matching SwarmPattern or null.
   */
  matchSwarmPattern(description: string): SwarmPattern | null {
    for (const sp of SWARM_PATTERNS) {
      if (sp.pattern.test(description)) return sp;
    }
    return null;
  }

  /**
   * Suggest swarm topology based on agent count.
   */
  suggestTopology(agentCount: number): SwarmTopology {
    if (agentCount <= 1) return 'hierarchical';
    if (agentCount === 2) return 'hierarchical';
    if (agentCount <= 4) return 'hierarchical';
    return 'mesh';
  }
}

export function createPatternMatcher(): PatternMatcher {
  return new PatternMatcher();
}
