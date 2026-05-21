/**
 * Buddy Providers — Ollama Provider (Phase 11)
 *
 * Local LLM fallback — free, offline, zero rate limits.
 *
 * Activated automatically when the Copilot circuit breaker opens
 * (e.g. after 5 consecutive 429 rate-limit errors). ProviderManager
 * skips Copilot and routes here until the circuit half-opens.
 *
 * Setup: install Ollama from https://ollama.ai, then:
 *   ollama pull codellama   ← recommended for code tasks
 *   ollama pull llama3.2    ← good general-purpose model
 *
 * Env: OLLAMA_HOST (default: http://localhost:11434)
 *
 * Used by:
 *   src/providers/provider-manager.ts
 */

import { Ollama } from 'ollama';
import { BaseProvider } from './base-provider.js';
import type {
  ProviderConfig,
  CompletionRequest,
  CompletionResponse,
} from './types.js';

export class OllamaProvider extends BaseProvider {
  private readonly client: Ollama;

  constructor(config: ProviderConfig) {
    super(config);
    this.client = new Ollama({
      host: config.baseUrl ?? process.env.OLLAMA_HOST ?? 'http://localhost:11434',
    });
  }

  // ── complete ──────────────────────────────────────────────────────────────

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const start    = Date.now();
    const model    = request.modelOverride ?? this.config.model;
    const messages = this.buildMessages(request);

    const raw = await this.breaker.execute(() =>
      this.client.chat({
        model,
        messages,
        options: {
          num_predict: request.maxTokens  ?? this.config.maxTokens  ?? 4096,
          temperature: request.temperature ?? this.config.temperature ?? 0.7,
        },
      }),
    );

    const tokensUsed = {
      prompt:     raw.prompt_eval_count ?? 0,
      completion: raw.eval_count        ?? 0,
      total:     (raw.prompt_eval_count ?? 0) + (raw.eval_count ?? 0),
    };

    return {
      content:   raw.message.content,
      model,
      provider:  this.config.name,
      tokensUsed,
      costUsd:   0,  // local model — always free
      latency:   Date.now() - start,
    };
  }

  // ── stream ────────────────────────────────────────────────────────────────

  async *stream(request: CompletionRequest): AsyncGenerator<string> {
    const model    = request.modelOverride ?? this.config.model;
    const messages = this.buildMessages(request);

    const generator = await this.client.chat({
      model,
      messages,
      stream: true,
    });

    for await (const chunk of generator) {
      if (chunk.message.content) yield chunk.message.content;
    }
  }

  // ── health + models ───────────────────────────────────────────────────────

  async isHealthy(): Promise<boolean> {
    try {
      await this.client.list();
      return true;
    } catch {
      return false;
    }
  }

  async listModels(): Promise<string[]> {
    const list = await this.client.list();
    return list.models.map(m => m.name);
  }
}
