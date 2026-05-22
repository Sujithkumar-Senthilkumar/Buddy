/**
 * Buddy Providers — Provider Manager (Phase 11)
 *
 * Orchestrates all providers with:
 *   - Priority-based failover (try Copilot first, fall to Ollama)
 *   - Per-request model selection via MultiModelRouter
 *   - Security gates (Phase 10): PII redaction, input validation, injection detection
 *   - Health check cache (30s TTL — avoids hammering /models on every request)
 *   - Response cache (60s TTL — identical task+taskType skips the LLM call)
 *   - Router stat updates after every completion (feeds adaptive routing)
 *   - Session-level cost accumulation
 *
 * Security gate order (mirrors Ruflo AIDefence ADR-0001):
 *   Gate 1 — PII redaction on context (before sending memories to LLM)
 *   Gate 2 — Input validation on task string
 *   Gate 3 — Prompt injection detection on task string
 *
 * Used by:
 *   src/providers/index.ts   (singleton)
 *   src/agents/agent-runner.ts  (via createProvider())
 *   src/tools/system-tools.ts   (via getHealthStatus())
 */

import { BaseProvider } from './base-provider.js';
import { OpenAIProvider } from './openai-provider.js';
import { OllamaProvider } from './ollama-provider.js';
import { MultiModelRouter, createMultiModelRouter } from './multi-model-router.js';
import {
  DEFAULT_PROVIDERS,
} from './types.js';
import type {
  ProviderConfig,
  CompletionRequest,
  CompletionResponse,
  ProviderHealth,
  TaskType,
} from './types.js';

// ── Security gates (Phase 10) ─────────────────────────────────────────────
import {
  getInputValidator,
  getPIIDetector,
  getPromptInjectionDetector,
} from '../security/index.js';

// ============================================================================
// Response cache entry
// ============================================================================

interface CacheEntry {
  response:  CompletionResponse;
  expiresAt: number;
}

// ============================================================================
// ProviderManager
// ============================================================================

export class ProviderManager {
  private readonly providers:     BaseProvider[];
  private readonly router:        MultiModelRouter;
  /** Health check cache — 30s TTL per provider */
  private readonly healthCache  = new Map<string, ProviderHealth>();
  /** Response cache — 60s TTL per (taskType:task) key */
  private readonly responseCache = new Map<string, CacheEntry>();

  private readonly HEALTH_TTL   = 30_000;   // 30 seconds
  private readonly RESPONSE_TTL = 60_000;   // 60 seconds

  constructor(configs: ProviderConfig[] = DEFAULT_PROVIDERS) {
    // Sort by priority ascending (1 = tried first)
    this.providers = configs
      .slice()
      .sort((a, b) => a.priority - b.priority)
      .map(c => this._createProvider(c));

    this.router = createMultiModelRouter();
  }

  // ── complete ──────────────────────────────────────────────────────────────

  /**
   * Complete a request with automatic failover across providers.
   *
   * Flow:
   *   1. Apply security gates on input
   *   2. Check response cache
   *   3. For each provider (priority order):
   *      a. Skip if circuit is open or health check fails
   *      b. Select model via router
   *      c. Call provider.complete()
   *      d. Update router stats
   *      e. Cache and return result
   *   4. Throw if all providers fail
   */
  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    // ── Security Gate 2: validate task input ─────────────────────────────
    const validator = getInputValidator();
    // allowHtml: true — task descriptions may be internally-generated SPARC
    // phase artifacts containing legitimate code patterns (onChange=, ${},
    // etc.). Gate 3 (prompt injection detector) below still runs.
    // maxLength 64 000 — SPARC Phase 4 runs 3 agents in parallel; combined
    // prior context routinely exceeds 16 K chars.
    const safeTask  = validator.validateString(request.task, {
      maxLength:     64_000,
      allowNewlines: true,
      allowHtml:     true,
    });

    // ── Security Gate 3: detect prompt injection ──────────────────────────
    const injectionResult = getPromptInjectionDetector().detect(safeTask);
    if (injectionResult.isInjection) {
      throw new Error(
        `Prompt injection attempt blocked (confidence: ${injectionResult.confidence.toFixed(2)}). ` +
        `Patterns: ${injectionResult.patterns.join(', ')}`,
      );
    }

    // ── Security Gate 1: redact PII from memory context ───────────────────
    let safeContext = request.context;
    if (safeContext) {
      safeContext = getPIIDetector().redact(safeContext);
    }

    const safeRequest: CompletionRequest = { ...request, task: safeTask, context: safeContext };

    // ── Response cache ────────────────────────────────────────────────────
    const cacheKey = this._cacheKey(safeRequest);
    const cached   = this.responseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.response, cached: true };
    }

    // ── Failover loop ─────────────────────────────────────────────────────
    const errors: Error[] = [];

    for (const provider of this.providers) {
      if (!(await this._isHealthy(provider))) continue;

      const model    = this.router.selectModel(safeRequest.taskType, provider.getModel());
      const start    = Date.now();

      try {
        const result = await provider.complete({ ...safeRequest, modelOverride: model });
        const latency = Date.now() - start;

        // Update router with success stats
        if (safeRequest.taskType) {
          this.router.updateRoute(safeRequest.taskType, model, true, latency);
        }

        // Cache response
        this.responseCache.set(cacheKey, {
          response:  result,
          expiresAt: Date.now() + this.RESPONSE_TTL,
        });

        return result;

      } catch (error) {
        const latency = Date.now() - start;
        errors.push(error as Error);

        if (safeRequest.taskType) {
          this.router.updateRoute(safeRequest.taskType, model, false, latency);
        }
        // Try next provider
      }
    }

    throw new Error(
      `All providers failed:\n${errors.map(e => `  • ${e.message}`).join('\n')}`,
    );
  }

  // ── stream ────────────────────────────────────────────────────────────────

  /**
   * Streaming completion — picks first healthy provider and streams chunks.
   * Security gates applied before streaming begins.
   */
  async *stream(request: CompletionRequest): AsyncGenerator<string> {
    const validator = getInputValidator();
    const safeTask  = validator.validateString(request.task, { maxLength: 16_000, allowNewlines: true, allowHtml: true });

    const injectionResult = getPromptInjectionDetector().detect(safeTask);
    if (injectionResult.isInjection) {
      throw new Error(`Prompt injection blocked during stream (confidence: ${injectionResult.confidence.toFixed(2)})`);
    }

    let safeContext = request.context;
    if (safeContext) safeContext = getPIIDetector().redact(safeContext);

    const safeRequest: CompletionRequest = { ...request, task: safeTask, context: safeContext };

    for (const provider of this.providers) {
      if (!(await this._isHealthy(provider))) continue;

      const model = this.router.selectModel(safeRequest.taskType, provider.getModel());

      try {
        yield* provider.stream({ ...safeRequest, modelOverride: model });
        return;
      } catch {
        // Try next provider
      }
    }

    throw new Error('All providers failed for streaming request');
  }

  // ── health ────────────────────────────────────────────────────────────────

  /** Get health status for all providers (uses cache) */
  async getHealthStatus(): Promise<ProviderHealth[]> {
    return Promise.all(this.providers.map(p => this._healthCheck(p)));
  }

  // ── cost + stats ──────────────────────────────────────────────────────────

  /** Total cost across all providers this session (USD) */
  getTotalCostUsd(): number {
    return this.providers.reduce((sum, p) => sum + p.getTotalCostUsd(), 0);
  }

  /** Routing table snapshot */
  getRoutingTable(): Record<string, string> {
    return this.router.getRoutingTable();
  }

  /** Override route for a task type (e.g. from user config) */
  overrideRoute(taskType: TaskType, model: string): void {
    this.router.overrideRoute(taskType, model);
  }

  getProvider(name: string): BaseProvider | undefined {
    return this.providers.find(p => p.getName() === name);
  }

  getRouter(): MultiModelRouter {
    return this.router;
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async _isHealthy(provider: BaseProvider): Promise<boolean> {
    // Circuit open = definitely not healthy
    if (provider.getCircuitState() === 'open') return false;

    const cached = this.healthCache.get(provider.getName());
    if (cached && Date.now() - cached.lastChecked.getTime() < this.HEALTH_TTL) {
      return cached.healthy;
    }

    const health = await this._healthCheck(provider);
    return health.healthy;
  }

  private async _healthCheck(provider: BaseProvider): Promise<ProviderHealth> {
    const start   = Date.now();
    let healthy   = false;
    let error: string | undefined;

    try {
      healthy = await provider.isHealthy();
    } catch (err) {
      error   = (err as Error).message;
      healthy = false;
    }

    const health: ProviderHealth = {
      name:         provider.getName(),
      healthy,
      latency:      Date.now() - start,
      error,
      lastChecked:  new Date(),
      circuitState: provider.getCircuitState(),
    };

    this.healthCache.set(provider.getName(), health);
    return health;
  }

  private _createProvider(config: ProviderConfig): BaseProvider {
    switch (config.type) {
      case 'openai': return new OpenAIProvider(config);
      case 'ollama': return new OllamaProvider(config);
      default: throw new Error(`Unknown provider type: ${(config as ProviderConfig).type}`);
    }
  }

  private _cacheKey(req: CompletionRequest): string {
    // Key on taskType + first 120 chars of task (avoid huge keys)
    return `${req.taskType ?? 'none'}:${req.task.slice(0, 120)}`;
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createProviderManager(configs?: ProviderConfig[]): ProviderManager {
  return new ProviderManager(configs);
}
