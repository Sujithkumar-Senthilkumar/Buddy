/**
 * Buddy Providers — OpenAI Provider (Phase 11)
 *
 * Primary provider for GitHub Copilot and direct OpenAI.
 *
 * Why ONE provider handles ALL Copilot models (GPT + Claude + Gemini):
 *   GitHub Copilot's proxy (https://api.githubcopilot.com) wraps every
 *   subscribed model in OpenAI-compatible format — same JSON, same SDK.
 *   Passing model: 'claude-sonnet-4-6' to this provider routes to Claude
 *   via Copilot's proxy. No AnthropicProvider needed.
 *
 * Authentication:
 *   GITHUB_TOKEN  — Copilot subscription (covers all models, flat-rate)
 *   OPENAI_API_KEY — direct OpenAI (billed per token, GPT models only)
 *
 * Used by:
 *   src/providers/provider-manager.ts
 */

import OpenAI from 'openai';
import { BaseProvider } from './base-provider.js';
import type {
  ProviderConfig,
  CompletionRequest,
  CompletionResponse,
  ToolCall,
} from './types.js';

export class OpenAIProvider extends BaseProvider {
  private readonly client: OpenAI;

  constructor(config: ProviderConfig) {
    super(config);
    this.client = new OpenAI({
      apiKey:  config.apiKey  ?? process.env.GITHUB_TOKEN ?? process.env.OPENAI_API_KEY,
      baseURL: config.baseUrl ?? process.env.GITHUB_COPILOT_API_URL,
      timeout: config.timeout ?? 30_000,
      // Copilot requires this header to identify the integration
      defaultHeaders: config.baseUrl?.includes('githubcopilot.com')
        ? { 'Copilot-Integration-Id': 'vscode-chat' }
        : undefined,
    });
  }

  // ── complete ──────────────────────────────────────────────────────────────

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const start = Date.now();
    const model = request.modelOverride ?? this.config.model;
    const messages = this.buildMessages(request);

    const raw = await this.breaker.execute(() =>
      this.client.chat.completions.create({
        model,
        messages,
        max_tokens:  request.maxTokens  ?? this.config.maxTokens  ?? 4096,
        temperature: request.temperature ?? this.config.temperature ?? 0.7,
        // Tool calling — agents pass their MCP tool definitions here
        ...(request.tools && request.tools.length > 0
          ? { tools: request.tools as OpenAI.Chat.ChatCompletionTool[], tool_choice: 'auto' }
          : {}),
      }),
    );

    const tokensUsed = {
      prompt:     raw.usage?.prompt_tokens     ?? 0,
      completion: raw.usage?.completion_tokens ?? 0,
      total:      raw.usage?.total_tokens      ?? 0,
    };

    return {
      content:   raw.choices[0]?.message?.content ?? '',
      model:     raw.model,
      provider:  this.config.name,
      tokensUsed,
      costUsd:   this.trackCost(model, tokensUsed),
      latency:   Date.now() - start,
      toolCalls: raw.choices[0]?.message?.tool_calls as ToolCall[] | undefined,
    };
  }

  // ── stream ────────────────────────────────────────────────────────────────

  async *stream(request: CompletionRequest): AsyncGenerator<string> {
    const model    = request.modelOverride ?? this.config.model;
    const messages = this.buildMessages(request);

    const chunks = await this.breaker.execute(() =>
      this.client.chat.completions.create({
        model,
        messages,
        max_tokens:  request.maxTokens  ?? this.config.maxTokens  ?? 4096,
        temperature: request.temperature ?? this.config.temperature ?? 0.7,
        stream: true,
      }),
    );

    for await (const chunk of chunks) {
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) yield delta;
    }
  }

  // ── health + models ───────────────────────────────────────────────────────

  async isHealthy(): Promise<boolean> {
    try {
      await this.client.models.list();
      return true;
    } catch {
      return false;
    }
  }

  async listModels(): Promise<string[]> {
    const list = await this.client.models.list();
    return list.data.map(m => m.id);
  }
}
