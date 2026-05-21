/**
 * Buddy Intelligence — Pattern Learner (Phase 8)
 *
 * Extracts reusable patterns from completed successful trajectories,
 * stores them in the Phase 6 HybridBackend (LanceDB + SQLite), and
 * retrieves semantically similar patterns via Phase 7 EmbeddingService.
 *
 * Equivalent to Ruflo's hooks_intelligence_learn + agentdb_pattern-store/search.
 *
 * How it works:
 *   1. learn(trajectory) — called after a 'success' verdict
 *      a. Filter steps with positive reward
 *      b. Build a plain-text action sequence string
 *      c. Embed it via EmbeddingService (384-dim vector)
 *      d. Store in HybridBackend as type:'pattern', namespace:'sona-patterns'
 *   2. findSimilar(task) — called before an agent starts
 *      a. Embed the task query
 *      b. hybridSearch in LanceDB for cosine-similar patterns
 *      c. Return top-K results
 *   3. updateConfidence(id, success) — closes the learning loop
 *      a. Retrieve pattern from SQLite by id
 *      b. Adjust confidence with exponential moving average
 */

import { randomBytes } from 'node:crypto';
import { getEmbeddingService } from '../embeddings/index.js';
import { getHybridBackend }    from '../memory/index.js';
import type { EmbeddingService }  from '../embeddings/index.js';
import type { HybridBackend }     from '../memory/index.js';
import type {
  AgentType,
  Trajectory,
  Pattern,
  PatternSearchResult,
} from './types.js';

// Namespace used in HybridBackend for all SONA-learned patterns
const PATTERN_NAMESPACE = 'sona-patterns';

// EMA alpha for confidence updates: higher = faster adaptation
const CONFIDENCE_ALPHA = 0.15;

// ============================================================================
// PatternLearner
// ============================================================================

export class PatternLearner {
  private readonly embedder: EmbeddingService;
  private readonly memory:   HybridBackend;

  constructor(
    embedder?: EmbeddingService,
    memory?:   HybridBackend,
  ) {
    this.embedder = embedder ?? getEmbeddingService();
    this.memory   = memory   ?? getHybridBackend();
  }

  // --------------------------------------------------------------------------
  // learn
  // --------------------------------------------------------------------------

  /**
   * Extract and store patterns from a successfully completed trajectory.
   * Only processes trajectories with verdict === 'success'.
   * Returns the list of newly stored Pattern objects (may be empty).
   */
  async learn(trajectory: Trajectory): Promise<Pattern[]> {
    if (trajectory.verdict !== 'success') return [];

    // Keep only steps that contributed positively
    const positiveSteps = trajectory.steps.filter(
      s => (s.reward ?? 0) > 0,
    );

    // Fall back to all steps if none were explicitly rewarded
    const steps = positiveSteps.length > 0
      ? positiveSteps
      : trajectory.steps;

    if (steps.length === 0) return [];

    // Build a compact action-chain description
    const actionChain = steps.map(s => s.action).join(' → ');
    const category    = inferCategory(trajectory);

    // Embed the action chain
    const embedding = await this.embedder.embed(actionChain);

    const pattern: Pattern = {
      id:          `pat-${randomBytes(6).toString('hex')}`,
      embedding,
      content:     actionChain,
      category,
      agentType:   trajectory.agentType,
      confidence:  0.7,
      usageCount:  0,
      successRate: 1.0,
      createdAt:   new Date(),
      lastUsed:    new Date(),
    };

    // Persist to HybridBackend
    await this.memory.store({
      id:        pattern.id,
      content:   pattern.content,
      type:      'pattern',
      agentId:   trajectory.agentId,
      namespace: PATTERN_NAMESPACE,
      embedding: pattern.embedding,
      timestamp: new Date(),
      metadata:  {
        category:    pattern.category,
        agentType:   pattern.agentType,
        confidence:  pattern.confidence,
        successRate: pattern.successRate,
        usageCount:  0,
      },
    });

    return [pattern];
  }

  // --------------------------------------------------------------------------
  // findSimilar
  // --------------------------------------------------------------------------

  /**
   * Find patterns semantically similar to the given task description.
   * Uses LanceDB ANN search (cosine similarity) via HybridBackend.
   */
  async findSimilar(
    task:    string,
    topK    = 5,
    threshold = 0.5,
  ): Promise<PatternSearchResult[]> {
    if (!task.trim()) return [];

    const results = await this.memory.hybridSearch(task, {
      k:             topK,
      minSimilarity: threshold,
      filter:        { namespace: PATTERN_NAMESPACE },
    });

    return results.map(r => ({
      pattern: {
        id:          r.id,
        embedding:   r.embedding ?? [],
        content:     r.content,
        category:    (r.metadata?.['category'] as string) ?? 'general',
        agentType:   (r.metadata?.['agentType'] as AgentType) ?? 'coder',
        confidence:  (r.metadata?.['confidence'] as number) ?? 0.5,
        usageCount:  (r.metadata?.['usageCount'] as number) ?? 0,
        successRate: (r.metadata?.['successRate'] as number) ?? 1.0,
        createdAt:   new Date(r.timestamp),
        lastUsed:    new Date(r.timestamp),
      },
      similarity: r.similarity,
    }));
  }

  // --------------------------------------------------------------------------
  // updateConfidence
  // --------------------------------------------------------------------------

  /**
   * Update a pattern's confidence using EMA after observing a new outcome.
   * success=true → nudge confidence up; false → nudge down.
   */
  async updateConfidence(patternId: string, success: boolean): Promise<void> {
    const existing = await this.memory.retrieve(patternId);
    if (!existing?.metadata) return;

    const currentConfidence = (existing.metadata['confidence'] as number) ?? 0.5;
    const currentSuccessRate = (existing.metadata['successRate'] as number) ?? 0.5;
    const usageCount = ((existing.metadata['usageCount'] as number) ?? 0) + 1;

    // EMA update
    const target = success ? 1.0 : 0.0;
    const newConfidence  = currentConfidence  + CONFIDENCE_ALPHA * (target - currentConfidence);
    const newSuccessRate = currentSuccessRate + CONFIDENCE_ALPHA * (target - currentSuccessRate);

    await this.memory.update({
      ...existing,
      metadata: {
        ...existing.metadata,
        confidence:  Math.max(0, Math.min(1, newConfidence)),
        successRate: Math.max(0, Math.min(1, newSuccessRate)),
        usageCount,
      },
    });
  }

  // --------------------------------------------------------------------------
  // getByCategory
  // --------------------------------------------------------------------------

  /** List all stored patterns for a given category (SQLite filter). */
  async getByCategory(
    category: string,
    agentType?: AgentType,
  ): Promise<Pattern[]> {
    const memories = await this.memory.query({
      namespace: PATTERN_NAMESPACE,
      type:      'pattern',
      limit:     100,
    });

    return memories
      .filter(m => {
        const cat = m.metadata?.['category'] as string | undefined;
        const at  = m.metadata?.['agentType'] as AgentType | undefined;
        return cat === category && (!agentType || at === agentType);
      })
      .map(m => ({
        id:          m.id,
        embedding:   m.embedding ?? [],
        content:     m.content,
        category:    (m.metadata?.['category'] as string) ?? 'general',
        agentType:   (m.metadata?.['agentType'] as AgentType) ?? 'coder',
        confidence:  (m.metadata?.['confidence'] as number) ?? 0.5,
        usageCount:  (m.metadata?.['usageCount'] as number) ?? 0,
        successRate: (m.metadata?.['successRate'] as number) ?? 1.0,
        createdAt:   new Date(m.timestamp),
        lastUsed:    new Date(m.timestamp),
      }));
  }
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Infer a category string from the trajectory context or step actions.
 * Used as the pattern's category tag.
 */
function inferCategory(trajectory: Trajectory): string {
  // Context-provided category takes priority
  if (typeof trajectory.context['category'] === 'string') {
    return trajectory.context['category'];
  }
  if (typeof trajectory.context['task'] === 'string') {
    return extractCategory(trajectory.context['task'] as string);
  }

  // Fall back to keywords in step actions
  const allText = trajectory.steps.map(s => s.action).join(' ').toLowerCase();
  return extractCategory(allText);
}

const CATEGORY_KEYWORDS: Array<[string, RegExp]> = [
  ['auth',        /\b(auth|login|jwt|oauth|token|password)\b/],
  ['testing',     /\b(test|spec|unit|assert|mock|vitest|jest)\b/],
  ['api',         /\b(api|endpoint|route|http|rest|graphql)\b/],
  ['database',    /\b(db|database|sql|query|migration|schema)\b/],
  ['refactor',    /\b(refactor|rename|extract|clean|lint)\b/],
  ['security',    /\b(security|vuln|xss|injection|csrf|sanitize)\b/],
  ['deploy',      /\b(deploy|ci|cd|docker|k8s|build|release)\b/],
  ['docs',        /\b(doc|readme|comment|jsdoc|typedoc)\b/],
  ['performance', /\b(perf|slow|optim|cache|latency|throughput)\b/],
];

function extractCategory(text: string): string {
  for (const [category, rx] of CATEGORY_KEYWORDS) {
    if (rx.test(text)) return category;
  }
  return 'general';
}

// ============================================================================
// Factory
// ============================================================================

export function createPatternLearner(
  embedder?: EmbeddingService,
  memory?:   HybridBackend,
): PatternLearner {
  return new PatternLearner(embedder, memory);
}
