/**
 * Buddy Intelligence — Mixture of Experts Router (Phase 8)
 *
 * Routes each task to the best agent type + model tier based on:
 *   1. Task type keyword matching (same logic as Phase 3 PatternMatcher)
 *   2. Per-expert success/latency history (UCB1 bandit — same as Phase 3 RouterBandit)
 *
 * Copilot model tiers (equivalent to Ruflo's Haiku/Sonnet/Opus):
 *   fast      → gpt-4o-mini / gemini-flash  — quick/cheap tasks
 *   standard  → gpt-4o / claude-sonnet-4    — normal coding tasks
 *   reasoning → o3 / o4-mini               — architecture, security, complex logic
 *
 * In Phase 14, the modelFamily hint is passed to vscode.lm.selectChatModels().
 * Until then, the tier is used by Phase 11 Providers to pick the right model.
 *
 * Outcomes must be fed back via recordOutcome() to enable learning.
 * Without feedback the router can only use static specialization scores.
 */

import type { AgentType, ModelTier, MoEExpert, MoERoute } from './types.js';

// ============================================================================
// Default Expert Definitions
// ============================================================================

/**
 * Static default experts. Each expert maps an agent type to:
 *   - a model tier (fast / standard / reasoning)
 *   - a Copilot model family hint for Phase 14
 *   - the task keywords it specialises in
 */
const DEFAULT_EXPERTS: MoEExpert[] = [
  {
    name:           'coder-standard',
    agentType:      'coder',
    modelTier:      'standard',
    modelFamily:    'gpt-4o',
    specialization: ['code', 'implement', 'build', 'feature', 'fix', 'function', 'class'],
    avgSuccessRate: 0.85,
    avgLatencyMs:   2000,
    totalTasks:     0,
  },
  {
    name:           'tester-fast',
    agentType:      'tester',
    modelTier:      'fast',
    modelFamily:    'gpt-4o-mini',
    specialization: ['test', 'spec', 'unit', 'assert', 'mock', 'coverage'],
    avgSuccessRate: 0.88,
    avgLatencyMs:   800,
    totalTasks:     0,
  },
  {
    name:           'reviewer-standard',
    agentType:      'reviewer',
    modelTier:      'standard',
    modelFamily:    'gpt-4o',
    specialization: ['review', 'check', 'quality', 'lint', 'style', 'improve'],
    avgSuccessRate: 0.90,
    avgLatencyMs:   1800,
    totalTasks:     0,
  },
  {
    name:           'architect-reasoning',
    agentType:      'architect',
    modelTier:      'reasoning',
    modelFamily:    'o3',
    specialization: ['design', 'architecture', 'system', 'plan', 'structure', 'diagram'],
    avgSuccessRate: 0.82,
    avgLatencyMs:   5000,
    totalTasks:     0,
  },
  {
    name:           'security-reasoning',
    agentType:      'security',
    modelTier:      'reasoning',
    modelFamily:    'claude-sonnet-4',
    specialization: ['security', 'vuln', 'audit', 'pentest', 'xss', 'injection', 'auth'],
    avgSuccessRate: 0.87,
    avgLatencyMs:   4500,
    totalTasks:     0,
  },
  {
    name:           'devops-standard',
    agentType:      'devops',
    modelTier:      'standard',
    modelFamily:    'gpt-4o',
    specialization: ['deploy', 'ci', 'cd', 'docker', 'pipeline', 'infra', 'build'],
    avgSuccessRate: 0.83,
    avgLatencyMs:   2200,
    totalTasks:     0,
  },
  {
    name:           'researcher-fast',
    agentType:      'researcher',
    modelTier:      'fast',
    modelFamily:    'gemini-2.0-flash',
    specialization: ['research', 'find', 'explore', 'analyse', 'investigate', 'compare'],
    avgSuccessRate: 0.86,
    avgLatencyMs:   1200,
    totalTasks:     0,
  },
  {
    name:           'docs-fast',
    agentType:      'docs',
    modelTier:      'fast',
    modelFamily:    'gpt-4o-mini',
    specialization: ['doc', 'readme', 'comment', 'explain', 'document', 'jsdoc'],
    avgSuccessRate: 0.92,
    avgLatencyMs:   900,
    totalTasks:     0,
  },
  {
    name:           'frontend-standard',
    agentType:      'frontend',
    modelTier:      'standard',
    modelFamily:    'gpt-4o',
    specialization: ['ui', 'component', 'react', 'css', 'html', 'frontend', 'page'],
    avgSuccessRate: 0.84,
    avgLatencyMs:   2100,
    totalTasks:     0,
  },
  {
    name:           'backend-standard',
    agentType:      'backend',
    modelTier:      'standard',
    modelFamily:    'gpt-4o',
    specialization: ['api', 'server', 'database', 'backend', 'endpoint', 'service'],
    avgSuccessRate: 0.85,
    avgLatencyMs:   2000,
    totalTasks:     0,
  },
];

// UCB1 exploration constant
const UCB1_C = 1.414;

// ============================================================================
// MoERouter
// ============================================================================

export class MoERouter {
  /** Mutable copy — updated by recordOutcome() */
  private readonly experts: Map<string, MoEExpert>;

  /** Per-expert win/loss for UCB1 */
  private readonly wins:   Map<string, number> = new Map();
  private readonly trials: Map<string, number> = new Map();

  constructor(initialExperts: MoEExpert[] = DEFAULT_EXPERTS) {
    this.experts = new Map(initialExperts.map(e => [e.name, { ...e }]));
    for (const e of initialExperts) {
      this.wins.set(e.name,   0);
      this.trials.set(e.name, 0);
    }
  }

  // --------------------------------------------------------------------------
  // route
  // --------------------------------------------------------------------------

  /**
   * Select the best expert for a task description.
   * Combines keyword specialization score + UCB1 history score.
   */
  route(task: string, preferredAgentType?: AgentType): MoERoute {
    const taskLower = task.toLowerCase();

    // If caller forces an agent type, find that expert
    if (preferredAgentType) {
      const expert = this.findByAgentType(preferredAgentType);
      if (expert) {
        return {
          expert,
          confidence: 0.9,
          reason:     `Explicit agent type: ${preferredAgentType}`,
        };
      }
    }

    const totalTrials = Array.from(this.trials.values()).reduce((s, n) => s + n, 0);

    // Score each expert
    const scored = Array.from(this.experts.values()).map(expert => {
      const spec    = this.specScore(expert, taskLower);
      const ucb1    = this.ucb1Score(expert.name, totalTrials);
      const score   = spec * 0.7 + ucb1 * 0.3;
      return { expert, score, spec };
    });

    scored.sort((a, b) => b.score - a.score);
    const best = scored[0];

    return {
      expert:     best.expert,
      confidence: Math.min(0.99, best.score),
      reason:     `Specialization match: ${best.spec.toFixed(2)}, UCB1 score applied`,
    };
  }

  // --------------------------------------------------------------------------
  // recordOutcome
  // --------------------------------------------------------------------------

  /**
   * Record a task outcome to update the UCB1 bandit and EMA success rate.
   * Must be called after every task to enable learning.
   */
  recordOutcome(
    expertName: string,
    success:    boolean,
    latencyMs?: number,
  ): void {
    const expert = this.experts.get(expertName);
    if (!expert) return;

    // UCB1 update
    const prev = this.trials.get(expertName) ?? 0;
    this.trials.set(expertName, prev + 1);
    if (success) {
      this.wins.set(expertName, (this.wins.get(expertName) ?? 0) + 1);
    }

    // EMA success rate
    const alpha = 0.15;
    expert.avgSuccessRate =
      expert.avgSuccessRate + alpha * ((success ? 1.0 : 0.0) - expert.avgSuccessRate);

    // EMA latency
    if (latencyMs !== undefined) {
      expert.avgLatencyMs =
        expert.avgLatencyMs + alpha * (latencyMs - expert.avgLatencyMs);
    }

    expert.totalTasks++;
  }

  // --------------------------------------------------------------------------
  // registerExpert
  // --------------------------------------------------------------------------

  /** Register a new or override an existing expert at runtime. */
  registerExpert(expert: MoEExpert): void {
    this.experts.set(expert.name, { ...expert });
    if (!this.wins.has(expert.name))   this.wins.set(expert.name, 0);
    if (!this.trials.has(expert.name)) this.trials.set(expert.name, 0);
  }

  // --------------------------------------------------------------------------
  // Accessors
  // --------------------------------------------------------------------------

  getExpert(name: string): MoEExpert | undefined {
    return this.experts.get(name);
  }

  listExperts(): MoEExpert[] {
    return Array.from(this.experts.values());
  }

  stats(): Record<string, { wins: number; trials: number; successRate: number }> {
    const out: Record<string, { wins: number; trials: number; successRate: number }> = {};
    for (const [name, expert] of this.experts) {
      out[name] = {
        wins:        this.wins.get(name)   ?? 0,
        trials:      this.trials.get(name) ?? 0,
        successRate: expert.avgSuccessRate,
      };
    }
    return out;
  }

  // --------------------------------------------------------------------------
  // Private
  // --------------------------------------------------------------------------

  private specScore(expert: MoEExpert, taskLower: string): number {
    if (expert.specialization.length === 0) return 0.1;
    const matches = expert.specialization.filter(kw => taskLower.includes(kw)).length;
    return matches / expert.specialization.length;
  }

  private ucb1Score(name: string, totalTrials: number): number {
    const t = this.trials.get(name) ?? 0;
    const w = this.wins.get(name)   ?? 0;
    if (t === 0 || totalTrials === 0) return 1.0; // unexplored = max optimism
    const exploit = w / t;
    const explore  = UCB1_C * Math.sqrt(Math.log(totalTrials) / t);
    return Math.min(1.0, exploit + explore);
  }

  private findByAgentType(type: AgentType): MoEExpert | undefined {
    for (const e of this.experts.values()) {
      if (e.agentType === type) return e;
    }
    return undefined;
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createMoERouter(experts?: MoEExpert[]): MoERouter {
  return new MoERouter(experts);
}
