/**
 * Buddy Intelligence — Reasoning Bank (Phase 8)
 *
 * Stores and retrieves reusable reasoning chains — ordered sequences of
 * reasoning steps that led to a successful conclusion for a given problem.
 *
 * Equivalent to Ruflo's agentdb ReasoningBank.
 *
 * Stored in HybridBackend as type:'context', namespace:'sona-reasoning'.
 * Semantic retrieval via EmbeddingService cosine similarity.
 *
 * Usage:
 *   const chain = await reasoningBank.store({
 *     problem:    'How to implement rate limiting?',
 *     steps:      ['Define window size', 'Track request counts', 'Reject on limit'],
 *     conclusion: 'Use sliding window counter in Redis',
 *     confidence: 0.9,
 *   })
 *
 *   const similar = await reasoningBank.findSimilar('add API throttling')
 *   // → [ { chain: { ... }, similarity: 0.87 } ]
 */

import { randomBytes } from 'node:crypto';
import { getEmbeddingService } from '../embeddings/index.js';
import { getHybridBackend }    from '../memory/index.js';
import type { EmbeddingService } from '../embeddings/index.js';
import type { HybridBackend }    from '../memory/index.js';
import type { ReasoningChain }   from './types.js';

const REASONING_NAMESPACE = 'sona-reasoning';
const CONFIDENCE_ALPHA    = 0.15;

// ============================================================================
// ReasoningBank
// ============================================================================

export class ReasoningBank {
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
  // store
  // --------------------------------------------------------------------------

  /**
   * Store a new reasoning chain.
   * The problem statement is embedded and stored in LanceDB for semantic retrieval.
   */
  async store(input: {
    problem:    string;
    steps:      string[];
    conclusion: string;
    confidence?: number;
  }): Promise<ReasoningChain> {
    const embedding = await this.embedder.embed(input.problem);
    const now = new Date();

    const chain: ReasoningChain = {
      id:         `rc-${randomBytes(6).toString('hex')}`,
      problem:    input.problem,
      steps:      input.steps,
      conclusion: input.conclusion,
      embedding,
      confidence: input.confidence ?? 0.7,
      usageCount: 0,
      createdAt:  now,
      lastUsed:   now,
    };

    await this.memory.store({
      id:        chain.id,
      content:   buildContent(chain),
      type:      'context',
      namespace: REASONING_NAMESPACE,
      embedding: chain.embedding,
      timestamp: now,
      metadata: {
        problem:    chain.problem,
        steps:      chain.steps,
        conclusion: chain.conclusion,
        confidence: chain.confidence,
        usageCount: 0,
      },
    });

    return chain;
  }

  // --------------------------------------------------------------------------
  // findSimilar
  // --------------------------------------------------------------------------

  /**
   * Find reasoning chains whose problem is semantically similar to the query.
   */
  async findSimilar(
    problem:   string,
    topK      = 3,
    threshold = 0.5,
  ): Promise<Array<{ chain: ReasoningChain; similarity: number }>> {
    if (!problem.trim()) return [];

    const results = await this.memory.hybridSearch(problem, {
      k:             topK,
      minSimilarity: threshold,
      filter:        { namespace: REASONING_NAMESPACE },
    });

    return results.map(r => ({
      chain: {
        id:         r.id,
        problem:    (r.metadata?.['problem']    as string)   ?? r.content,
        steps:      (r.metadata?.['steps']      as string[]) ?? [],
        conclusion: (r.metadata?.['conclusion'] as string)   ?? '',
        embedding:  r.embedding ?? [],
        confidence: (r.metadata?.['confidence'] as number)   ?? 0.5,
        usageCount: (r.metadata?.['usageCount'] as number)   ?? 0,
        createdAt:  new Date(r.timestamp),
        lastUsed:   new Date(r.timestamp),
      },
      similarity: r.similarity,
    }));
  }

  // --------------------------------------------------------------------------
  // recordUsage
  // --------------------------------------------------------------------------

  /**
   * Update usage count and confidence after applying a reasoning chain.
   */
  async recordUsage(chainId: string, success: boolean): Promise<void> {
    const existing = await this.memory.retrieve(chainId);
    if (!existing?.metadata) return;

    const currentConfidence = (existing.metadata['confidence'] as number) ?? 0.5;
    const usageCount = ((existing.metadata['usageCount'] as number) ?? 0) + 1;

    const target = success ? 1.0 : 0.0;
    const newConfidence = currentConfidence + CONFIDENCE_ALPHA * (target - currentConfidence);

    await this.memory.update({
      ...existing,
      metadata: {
        ...existing.metadata,
        confidence: Math.max(0, Math.min(1, newConfidence)),
        usageCount,
      },
    });
  }
}

// ============================================================================
// Helpers
// ============================================================================

function buildContent(chain: ReasoningChain): string {
  return [
    `Problem: ${chain.problem}`,
    `Steps: ${chain.steps.join(' → ')}`,
    `Conclusion: ${chain.conclusion}`,
  ].join('\n');
}

// ============================================================================
// Factory
// ============================================================================

export function createReasoningBank(
  embedder?: EmbeddingService,
  memory?:   HybridBackend,
): ReasoningBank {
  return new ReasoningBank(embedder, memory);
}
