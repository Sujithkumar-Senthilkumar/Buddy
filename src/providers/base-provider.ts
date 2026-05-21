/**
 * Buddy Providers — Base Provider (Phase 11)
 *
 * Abstract base class for all providers. Wires in:
 *   CircuitBreaker — tracks consecutive failures per provider.
 *                    Opens after threshold failures, preventing cascade 429s.
 *   Cost Tracking  — accumulates per-session cost for billing transparency.
 *
 * Circuit breaker states (from Ruflo v3 pattern):
 *   CLOSED    → normal operation, requests flow through
 *   OPEN      → requests blocked, ProviderManager skips this provider
 *   HALF-OPEN → one test request allowed after resetTimeout elapses
 *
 * Used by:
 *   src/providers/openai-provider.ts
 *   src/providers/ollama-provider.ts
 */

import type {
  ProviderConfig,
  CompletionRequest,
  CompletionResponse,
  Message,
  MODEL_COST_PER_1K,
} from './types.js';

// Re-import constant (not type)
import { MODEL_COST_PER_1K as COST_TABLE } from './types.js';

// ============================================================================
// Circuit Breaker
// ============================================================================

export type CircuitState = 'closed' | 'open' | 'half-open';

export class CircuitBreaker {
  private failures  = 0;
  private lastFail  = 0;
  private state: CircuitState = 'closed';

  constructor(
    private readonly name: string,
    /** Number of consecutive failures before opening */
    private readonly threshold: number = 5,
    /** Milliseconds to wait before trying again (half-open) */
    private readonly resetTimeout: number = 60_000,
  ) {}

  /**
   * Execute fn through the circuit breaker.
   * Throws immediately if circuit is OPEN.
   * Tracks success/failure to transition states.
   */
  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === 'open') {
      if (Date.now() - this.lastFail > this.resetTimeout) {
        this.state = 'half-open';
      } else {
        throw new Error(
          `Circuit breaker [${this.name}] is OPEN — provider unavailable. ` +
          `Retrying after ${Math.ceil((this.resetTimeout - (Date.now() - this.lastFail)) / 1000)}s.`,
        );
      }
    }

    try {
      const result = await fn();
      this._onSuccess();
      return result;
    } catch (error) {
      this._onFailure();
      throw error;
    }
  }

  getState(): CircuitState { return this.state; }
  getFailures(): number    { return this.failures; }

  /** Manually reset (used in tests and after config changes) */
  reset(): void {
    this.failures = 0;
    this.lastFail = 0;
    this.state    = 'closed';
  }

  private _onSuccess(): void {
    this.failures = 0;
    this.state    = 'closed';
  }

  private _onFailure(): void {
    this.failures++;
    this.lastFail = Date.now();
    if (this.failures >= this.threshold) {
      this.state = 'open';
    }
  }
}

// ============================================================================
// Abstract Base Provider
// ============================================================================

export abstract class BaseProvider {
  protected readonly breaker: CircuitBreaker;
  private _totalCostUsd = 0;

  constructor(protected readonly config: ProviderConfig) {
    this.breaker = new CircuitBreaker(config.name);
  }

  // ── Abstract interface ────────────────────────────────────────────────────

  /** Full completion — returns complete response after model finishes */
  abstract complete(request: CompletionRequest): Promise<CompletionResponse>;

  /** Streaming completion — yields text chunks as they arrive */
  abstract stream(request: CompletionRequest): AsyncGenerator<string>;

  /** Health check — returns true if provider is reachable */
  abstract isHealthy(): Promise<boolean>;

  /** List available models from this provider */
  abstract listModels(): Promise<string[]>;

  // ── Accessors ─────────────────────────────────────────────────────────────

  getName(): string       { return this.config.name; }
  getModel(): string      { return this.config.model; }
  getPriority(): number   { return this.config.priority; }
  getType(): string       { return this.config.type; }
  getCircuitState(): CircuitState { return this.breaker.getState(); }
  getTotalCostUsd(): number       { return this._totalCostUsd; }

  // ── Cost tracking ─────────────────────────────────────────────────────────

  /**
   * Compute per-request cost from token counts and accumulate session total.
   * Returns 0 for Ollama and any model not in the cost table (flat-rate Copilot).
   */
  protected trackCost(
    model: string,
    tokensUsed: CompletionResponse['tokensUsed'],
  ): number {
    const rates = COST_TABLE[model];
    if (!rates) return 0;  // Ollama / unknown / Copilot flat-rate

    const cost =
      (tokensUsed.prompt     / 1000) * rates.prompt +
      (tokensUsed.completion / 1000) * rates.completion;

    this._totalCostUsd += cost;
    return cost;
  }

  // ── Message building ──────────────────────────────────────────────────────

  /**
   * Build the messages array from a CompletionRequest.
   *
   * Message order:
   *   1. system   — agent's role/capability prompt
   *   2. system   — injected memory context (if any), PII already redacted
   *   3. user     — the actual task
   */
  protected buildMessages(request: CompletionRequest): Message[] {
    const messages: Message[] = [];

    if (request.system) {
      messages.push({ role: 'system', content: request.system });
    }

    if (request.context) {
      messages.push({
        role:    'system',
        content: `Relevant context from memory and past patterns:\n${request.context}`,
      });
    }

    messages.push({ role: 'user', content: request.task });
    return messages;
  }
}
