/**
 * Buddy Providers — Shared Types (Phase 11)
 *
 * All types for the provider system: config, requests/responses,
 * tool calling, health, cost tracking, and task-type mapping.
 *
 * Design notes:
 *   - ProviderConfig.type is only 'openai' | 'ollama' — Copilot's proxy wraps
 *     ALL subscribed models (GPT, Claude, Gemini) in OpenAI-compatible format,
 *     so there is no separate AnthropicProvider or GoogleProvider needed.
 *   - taskType drives MultiModelRouter's per-request model selection.
 *   - MODEL_COST_PER_1K is reference-only when using Copilot subscription
 *     (flat-rate). It becomes real when using direct API keys.
 */

// ============================================================================
// Provider + Task Types
// ============================================================================

export type ProviderType = 'openai' | 'ollama';

export type TaskType =
  | 'code'      // write / fix / refactor code
  | 'test'      // write unit/integration tests
  | 'review'    // code review, quality audit
  | 'docs'      // generate documentation
  | 'research'  // technical research, analysis
  | 'security'  // security audit, CVE scan
  | 'general';  // catch-all / cheap default

// ============================================================================
// Configuration
// ============================================================================

export interface ProviderConfig {
  /** Unique name for this provider instance (e.g. 'copilot', 'ollama-local') */
  name: string;

  /** Provider type — determines which provider class to instantiate */
  type: ProviderType;

  /**
   * API key.
   * For Copilot: use GITHUB_TOKEN (covers all subscribed models — GPT + Claude).
   * For direct OpenAI: use OPENAI_API_KEY.
   * For Ollama: not required.
   */
  apiKey?: string;

  /**
   * Base URL override.
   * For Copilot: 'https://api.githubcopilot.com' (all models via one endpoint).
   * For direct OpenAI: leave undefined (uses OpenAI default).
   * For Ollama: 'http://localhost:11434' (or OLLAMA_HOST env var).
   */
  baseUrl?: string;

  /** Default model. MultiModelRouter overrides this per-request via taskType. */
  model: string;

  /** Max tokens for completions (default 4096) */
  maxTokens?: number;

  /** Temperature (default 0.7) */
  temperature?: number;

  /** Request timeout in ms (default 30000) */
  timeout?: number;

  /**
   * Priority order — lower number = tried first.
   * 1 = primary (Copilot), 2 = fallback (Ollama).
   */
  priority: number;
}

// ============================================================================
// Message Format (internal — used when building API payloads)
// ============================================================================

export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

// ============================================================================
// Tool Calling (OpenAI function-calling format)
// ============================================================================

export interface LLMTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, unknown>;
      required?: string[];
    };
  };
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    /** JSON-encoded arguments string */
    arguments: string;
  };
}

// ============================================================================
// Completion Request / Response
// ============================================================================

export interface CompletionRequest {
  /** System prompt for the agent (from agent-types definition) */
  system?: string;

  /**
   * Injected context from Phase 6 memory + Phase 8 SONA patterns.
   * PII is redacted before this reaches the LLM (security gate 1).
   */
  context?: string;

  /**
   * The user task / prompt.
   * Input-validated (security gate 2) and injection-checked (gate 3)
   * before being sent to the LLM.
   */
  task: string;

  /**
   * Task type — drives MultiModelRouter to select the right model.
   * Maps from AgentType via AGENT_TASK_TYPE_MAP.
   */
  taskType?: TaskType;

  /**
   * Skip the router and force a specific model name.
   * Useful for tests and one-off overrides.
   */
  modelOverride?: string;

  /** Override max tokens for this request */
  maxTokens?: number;

  /** Override temperature for this request */
  temperature?: number;

  /**
   * Tool definitions — agents pass their MCP tool list here.
   * The LLM can call these tools to interact with the Buddy MCP server.
   */
  tools?: LLMTool[];
}

export interface CompletionResponse {
  /** The model's text response */
  content: string;

  /** Actual model used (may differ from config if overridden by router) */
  model: string;

  /** Provider name that handled this request */
  provider: string;

  /** Token usage breakdown */
  tokensUsed: {
    prompt: number;
    completion: number;
    total: number;
  };

  /**
   * Estimated cost in USD.
   * 0 for Ollama (free local model).
   * 0 for Copilot subscription (flat-rate — tracked for reference only).
   * Real cost when using direct OpenAI / Anthropic API keys.
   */
  costUsd: number;

  /** End-to-end latency in milliseconds */
  latency: number;

  /** True if this response was served from the response cache */
  cached?: boolean;

  /**
   * Tool calls requested by the model (populated when LLM uses function calling).
   * Caller is responsible for executing these and feeding results back.
   */
  toolCalls?: ToolCall[];
}

// ============================================================================
// Provider Health
// ============================================================================

export interface ProviderHealth {
  name: string;
  healthy: boolean;
  latency?: number;
  error?: string;
  lastChecked: Date;
  circuitState: 'closed' | 'open' | 'half-open';
}

// ============================================================================
// Cost Table
// ============================================================================

/**
 * Cost per 1,000 tokens in USD.
 *
 * NOTE: When using GitHub Copilot subscription these are flat-rate — you are
 * NOT billed per-token. This table is tracked for reference / transparency,
 * and becomes real cost if you switch to direct API keys.
 */
export const MODEL_COST_PER_1K: Record<string, { prompt: number; completion: number }> = {
  // ── GPT models (direct OpenAI pricing) ────────────────────────────────────
  'gpt-4.1':           { prompt: 0.002,    completion: 0.008   },
  'gpt-4o':            { prompt: 0.005,    completion: 0.015   },
  'gpt-4o-mini':       { prompt: 0.00015,  completion: 0.0006  },
  'o3-mini':           { prompt: 0.0011,   completion: 0.0044  },
  // ── Claude models (direct Anthropic pricing) ──────────────────────────────
  'claude-sonnet-4-6': { prompt: 0.003,    completion: 0.015   },
  'claude-sonnet-4-5': { prompt: 0.003,    completion: 0.015   },
  'claude-haiku-4-5':  { prompt: 0.0008,   completion: 0.004   },
  // ── Ollama / local: always 0 (any model not listed = 0 via fallback) ──────
};

// ============================================================================
// Agent → Task Type Mapping
// ============================================================================

/**
 * Maps each AgentType to the TaskType used by MultiModelRouter.
 * Drives which model is selected for a given agent's work.
 */
export const AGENT_TASK_TYPE_MAP: Record<string, TaskType> = {
  coder:      'code',
  tester:     'test',
  reviewer:   'review',
  architect:  'general',   // architect plans broadly, not just code
  security:   'security',
  devops:     'general',
  researcher: 'research',
  docs:       'docs',
  frontend:   'code',
  backend:    'code',
};

// ============================================================================
// Default Provider Configurations
// ============================================================================

export const DEFAULT_PROVIDERS: ProviderConfig[] = [
  {
    name:        'copilot',
    type:        'openai',
    // GITHUB_TOKEN covers all Copilot-subscribed models (GPT + Claude)
    // OPENAI_API_KEY is used if not on Copilot (direct billing)
    apiKey:      process.env.GITHUB_TOKEN ?? process.env.OPENAI_API_KEY,
    // Copilot proxy — all subscribed models accessible via this single endpoint
    baseUrl:     process.env.GITHUB_COPILOT_API_URL ?? 'https://api.githubcopilot.com',
    // Default model — overridden per-request by MultiModelRouter
    model:       'claude-sonnet-4-6',
    priority:    1,
    maxTokens:   4096,
    temperature: 0.7,
    timeout:     30_000,
  },
  {
    name:        'ollama-local',
    type:        'ollama',
    // OLLAMA_HOST matches the env var name in api.md reference
    baseUrl:     process.env.OLLAMA_HOST ?? 'http://localhost:11434',
    model:       'codellama',
    priority:    2,
    maxTokens:   4096,
    temperature: 0.7,
    timeout:     60_000,  // local inference can be slower
  },
];
