/**
 * Buddy Providers — Token Optimizer (Phase 11)
 *
 * Minimises token usage without losing relevant context.
 * Buddy-specific — Ruflo handles this implicitly; here it's an explicit utility.
 *
 * Used by:
 *   src/providers/provider-manager.ts  — buildContext() before each completion
 *   src/agents/agent-runner.ts         — trimContext() on SONA context
 */

// ============================================================================
// TokenOptimizer
// ============================================================================

export class TokenOptimizer {
  /**
   * Estimate token count using the GPT rule of thumb: ~4 chars per token.
   * Accurate enough for budgeting; use tiktoken for exact counts.
   */
  estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
  }

  /**
   * Hard-trim text to fit within maxTokens.
   * Keeps the END of the text (most recent = most relevant for code context).
   * Prepends '[...trimmed...]' marker so the LLM knows context was cut.
   */
  trimContext(context: string, maxTokens: number): string {
    const maxChars = maxTokens * 4;
    if (context.length <= maxChars) return context;
    return `[...trimmed ${this.estimateTokens(context) - maxTokens} tokens...]\n` +
           context.slice(context.length - maxChars);
  }

  /**
   * Select the highest-priority memories that fit within a token budget.
   * Memories are assumed to be already ranked by relevance (highest first).
   * Returns the subset that fits, stopping when budget is exhausted.
   */
  selectRelevantMemories<T extends { content: string; score?: number }>(
    memories: T[],
    budget: number,
  ): T[] {
    const selected: T[] = [];
    let used = 0;

    for (const m of memories) {
      const cost = this.estimateTokens(m.content);
      if (used + cost > budget) break;
      selected.push(m);
      used += cost;
    }

    return selected;
  }

  /**
   * Build a context string from memory entries within a token budget.
   * Formats each memory as "[type] content" lines.
   * Called by ProviderManager to build the `context` field of CompletionRequest.
   */
  buildContext(
    memories: Array<{ content: string; type: string }>,
    budget: number,
  ): string {
    const selected = this.selectRelevantMemories(memories, budget);
    return selected.map(m => `[${m.type}] ${m.content}`).join('\n');
  }

  /**
   * Compute the token budget remaining after reserving space for:
   *   system prompt, task description, and response headroom.
   */
  computeContextBudget(options: {
    modelMaxTokens: number;
    systemPromptTokens: number;
    taskTokens: number;
    responseHeadroom?: number;
  }): number {
    const headroom = options.responseHeadroom ?? 1024;
    const budget = options.modelMaxTokens
      - options.systemPromptTokens
      - options.taskTokens
      - headroom;
    return Math.max(0, budget);
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createTokenOptimizer(): TokenOptimizer {
  return new TokenOptimizer();
}
