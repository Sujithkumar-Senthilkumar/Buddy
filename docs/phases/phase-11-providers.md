# Phase 11 — Providers

## Goal
Build the multi-LLM provider system with Copilot/OpenAI as primary and Ollama as local fallback, with automatic failover, circuit breaking, cost tracking, and streaming.

## What You're Building

```
src/providers/
├── types.ts              ← all shared types
├── base-provider.ts      ← abstract class + circuit breaker + cost tracking
├── openai-provider.ts    ← Copilot/OpenAI (primary) — streaming + tool calling
├── ollama-provider.ts    ← local fallback — streaming
├── multi-model-router.ts ← task type → model routing table + bandit updates
├── token-optimizer.ts    ← trim/estimate/summarize context within token budget
└── provider-manager.ts   ← failover + health cache + per-request model override
```

## Dependencies

```bash
pnpm add openai ollama
```

---

## How Parallel Models Work in Copilot

This is important to understand before building.

### The short answer: Yes, parallel calls work

Each `complete()` call is an independent async HTTP request. Node.js does not block on them.
When the swarm runs 3 agents simultaneously, all 3 HTTP requests fire at once:

```
SwarmCoordinator spawns agents via Promise.all()
    │
    ├── Agent: coder     → router → claude-sonnet-4-6 → HTTP req 1 ─┐
    ├── Agent: tester    → router → claude-haiku-4-5  → HTTP req 2  ├── all 3 in parallel
    └── Agent: docs      → router → claude-haiku-4-5  → HTTP req 3 ─┘
                                     │
                               results arrive as each finishes
                                     │
                               SwarmCoordinator merges
```

### How a task gets the right model (per-request model override)

The old design had a gap: `complete()` used the provider's `model` set at startup.
But `MultiModelRouter` needs to pick a different model per task.

**Fix:** `CompletionRequest` has a `taskType` field. `ProviderManager.complete()` calls
`router.selectModel(taskType)` and passes the selected model **as a per-request override**.
The provider config default is never mutated.

```
Agent(type='coder') calls:
  providerManager.complete({ task: '...', taskType: 'code' })
                                │
              router.selectModel('code') → 'gpt-4o'
                                │
              OpenAI request: { model: 'gpt-4o', ... }   ← only this request uses gpt-4o
```

### All your Copilot models work through ONE provider — no separate Anthropic provider needed

This is the most important thing to understand:

GitHub Copilot's API proxy wraps **every model in your subscription** — GPT, Claude, Gemini —
all in **OpenAI-compatible format**. Same JSON shape, same endpoint, same `openai` npm package.

```
OpenAIProvider
  baseURL = https://api.githubcopilot.com
  apiKey  = GITHUB_TOKEN

  { model: 'gpt-4.1',            ... }  ✅ GPT-5.4 / GPT-4.1
  { model: 'claude-sonnet-4-6',  ... }  ✅ Claude Sonnet 4.6
  { model: 'claude-sonnet-4-5',  ... }  ✅ Claude Sonnet 4.5
  { model: 'claude-haiku-4-5',   ... }  ✅ Claude Haiku 4.5
```

You do NOT need a separate `AnthropicProvider`. One `OpenAIProvider` handles all of them.
MultiModelRouter just picks which model name to pass per task type.

### How to discover your exact model identifiers

Copilot's API returns all available models dynamically. Call this once on startup:

```typescript
// In your app startup or CLI tool:
const provider = new OpenAIProvider(DEFAULT_PROVIDERS[0])
const models = await provider.listModels()
console.log('Available Copilot models:', models)
// e.g. ['gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'claude-sonnet-4-6',
//       'claude-sonnet-4-5', 'claude-haiku-4-5', 'o3-mini', ...]
```

This gives you the exact API identifiers to put in the routing table — the model names
shown in the VS Code Copilot UI may differ slightly from the API identifiers.

### The real concern: Copilot rate limits

Copilot enforces **requests-per-minute** and **tokens-per-minute** per user account.
10 parallel agents simultaneously = HTTP 429 rate limit errors.

This is why **circuit breaker** is mandatory here:

```
5 consecutive 429s → circuit OPENS
                          │
                    ProviderManager skips OpenAI/Copilot
                          │
                    fails over to Ollama (local, no rate limit)
                          │
                    after 60s → circuit HALF-OPEN → test one request
                          │
                    if success → circuit CLOSES → back to Copilot
```

Without circuit breaker, every agent would keep retrying Copilot and amplify the 429 storm.

---

## Step 1 — Types (types.ts)

```typescript
interface ProviderConfig {
  name: string
  type: 'openai' | 'ollama'
  apiKey?: string
  baseUrl?: string        // set to Copilot endpoint, or leave blank for OpenAI
  model: string           // default model for this provider
  maxTokens?: number
  temperature?: number
  timeout?: number
  priority: number        // lower = tried first (1 = primary, 2 = fallback)
}

// TaskType drives per-request model selection via MultiModelRouter
type TaskType = 'code' | 'test' | 'review' | 'docs' | 'research' | 'security' | 'general'

interface CompletionRequest {
  system?: string         // system prompt
  context?: string        // injected context (memories, patterns)
  task: string            // user message / task description
  taskType?: TaskType     // used by ProviderManager to pick the right model
  modelOverride?: string  // skip router, force a specific model
  maxTokens?: number
  temperature?: number
  tools?: LLMTool[]       // tool definitions for tool-calling agents
  stream?: boolean        // return AsyncGenerator instead of full response
}

interface CompletionResponse {
  content: string
  model: string
  provider: string
  tokensUsed: {
    prompt: number
    completion: number
    total: number
  }
  costUsd: number         // estimated cost in USD (0 for Ollama)
  latency: number
  cached?: boolean
  toolCalls?: ToolCall[]  // populated when model uses a tool
}

// LLM tool definition (OpenAI function-calling format)
interface LLMTool {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: {
      type: 'object'
      properties: Record<string, unknown>
      required?: string[]
    }
  }
}

// Tool call returned by model
interface ToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string    // JSON string
  }
}

interface ProviderHealth {
  name: string
  healthy: boolean
  latency?: number
  error?: string
  lastChecked: Date
  circuitState: 'closed' | 'open' | 'half-open'
}

// Cost per 1k tokens per model (USD)
// NOTE: If using GitHub Copilot subscription, all models below are flat-rate
// (included in your subscription). costUsd will still be tracked for reference
// but you are NOT being billed per-token via Copilot.
// Only matters if you switch to direct OpenAI / Anthropic API keys.
const MODEL_COST_PER_1K: Record<string, { prompt: number; completion: number }> = {
  // ── GPT models (direct OpenAI pricing) ────────────────────────────────
  'gpt-4.1':          { prompt: 0.002,   completion: 0.008  },
  'gpt-4o':           { prompt: 0.005,   completion: 0.015  },
  'gpt-4o-mini':      { prompt: 0.00015, completion: 0.0006 },
  'o3-mini':          { prompt: 0.0011,  completion: 0.0044 },
  // ── Claude models (direct Anthropic pricing) ──────────────────────────
  'claude-sonnet-4-6':{ prompt: 0.003,   completion: 0.015  },
  'claude-sonnet-4-5':{ prompt: 0.003,   completion: 0.015  },
  'claude-haiku-4-5': { prompt: 0.0008,  completion: 0.004  },
  // ── Ollama / local models: always free ────────────────────────────────
  // (any model not listed = 0 cost, handled by trackCost() fallback)
}
```

## Step 2 — Base Provider (base-provider.ts)

Includes circuit breaker (from Ruflo v3 pattern) and cost tracking.

```typescript
// ── Circuit Breaker ──────────────────────────────────────────────────────
// Tracks consecutive failures per provider.
// CLOSED  → normal operation
// OPEN    → stop sending requests (wait resetTimeout)
// HALF-OPEN → send one test request; if ok → CLOSED, if fail → OPEN again
class CircuitBreaker {
  private failures = 0
  private lastFailure = 0
  private state: 'closed' | 'open' | 'half-open' = 'closed'

  constructor(
    private readonly name: string,
    private readonly threshold: number = 5,      // failures before opening
    private readonly resetTimeout: number = 60_000 // ms before trying again
  ) {}

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === 'open') {
      if (Date.now() - this.lastFailure > this.resetTimeout) {
        this.state = 'half-open'
      } else {
        throw new Error(`Circuit breaker [${this.name}] is OPEN — provider unavailable`)
      }
    }

    try {
      const result = await fn()
      this.failures = 0
      this.state = 'closed'
      return result
    } catch (error) {
      this.failures++
      this.lastFailure = Date.now()
      if (this.failures >= this.threshold) this.state = 'open'
      throw error
    }
  }

  getState(): 'closed' | 'open' | 'half-open' { return this.state }
  reset(): void { this.failures = 0; this.state = 'closed' }
}

// ── Base Provider ────────────────────────────────────────────────────────
abstract class BaseProvider {
  protected readonly breaker: CircuitBreaker
  private totalCostUsd = 0

  constructor(protected config: ProviderConfig) {
    this.breaker = new CircuitBreaker(config.name)
  }

  // Must implement in each provider
  abstract complete(request: CompletionRequest): Promise<CompletionResponse>
  abstract stream(request: CompletionRequest): AsyncGenerator<string>
  abstract isHealthy(): Promise<boolean>
  abstract listModels(): Promise<string[]>

  getName(): string    { return this.config.name }
  getModel(): string   { return this.config.model }
  getPriority(): number { return this.config.priority }
  getCircuitState(): string { return this.breaker.getState() }
  getTotalCostUsd(): number  { return this.totalCostUsd }

  // Call this after every completion to accumulate cost
  protected trackCost(model: string, tokensUsed: CompletionResponse['tokensUsed']): number {
    const rates = MODEL_COST_PER_1K[model]
    if (!rates) return 0  // Ollama or unknown model = free
    const cost =
      (tokensUsed.prompt / 1000) * rates.prompt +
      (tokensUsed.completion / 1000) * rates.completion
    this.totalCostUsd += cost
    return cost
  }

  protected buildMessages(request: CompletionRequest, modelOverride?: string): Message[] {
    const messages: Message[] = []

    if (request.system) {
      messages.push({ role: 'system', content: request.system })
    }

    if (request.context) {
      messages.push({
        role: 'system',
        content: `Relevant context from memory:\n${request.context}`,
      })
    }

    messages.push({ role: 'user', content: request.task })
    return messages
  }
}
```

## Step 3 — OpenAI Provider (openai-provider.ts)

Primary provider — works with GitHub Copilot (OpenAI-compatible API) and direct OpenAI.

**Copilot endpoint note:**
- Set `GITHUB_COPILOT_API_URL` env var to point at Copilot's proxy (e.g. `https://api.githubcopilot.com`)
- Or leave `baseUrl` blank to hit OpenAI directly
- The `openai` npm package handles both — same code, different `baseURL`

```typescript
class OpenAIProvider extends BaseProvider {
  private client: OpenAI

  constructor(config: ProviderConfig) {
    super(config)
    this.client = new OpenAI({
      apiKey: config.apiKey ?? process.env.OPENAI_API_KEY ?? process.env.GITHUB_TOKEN,
      baseURL: config.baseUrl ?? process.env.GITHUB_COPILOT_API_URL,
      timeout: config.timeout ?? 30_000,
    })
  }

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const start = Date.now()
    const model = request.modelOverride ?? this.config.model
    const messages = this.buildMessages(request)

    // Circuit breaker wraps the actual API call
    const response = await this.breaker.execute(() =>
      this.client.chat.completions.create({
        model,
        messages,
        max_tokens:  request.maxTokens  ?? this.config.maxTokens  ?? 4096,
        temperature: request.temperature ?? this.config.temperature ?? 0.7,
        // Tool calling — agents use this to call MCP tools
        ...(request.tools ? { tools: request.tools, tool_choice: 'auto' } : {}),
      })
    )

    const tokensUsed = {
      prompt:     response.usage?.prompt_tokens     ?? 0,
      completion: response.usage?.completion_tokens ?? 0,
      total:      response.usage?.total_tokens      ?? 0,
    }

    return {
      content:    response.choices[0].message.content ?? '',
      model:      response.model,
      provider:   this.config.name,
      tokensUsed,
      costUsd:    this.trackCost(model, tokensUsed),
      latency:    Date.now() - start,
      toolCalls:  response.choices[0].message.tool_calls as ToolCall[] | undefined,
    }
  }

  // Streaming — yields text chunks as they arrive
  async *stream(request: CompletionRequest): AsyncGenerator<string> {
    const model = request.modelOverride ?? this.config.model
    const messages = this.buildMessages(request)

    const stream = await this.breaker.execute(() =>
      this.client.chat.completions.create({
        model,
        messages,
        max_tokens:  request.maxTokens  ?? this.config.maxTokens  ?? 4096,
        temperature: request.temperature ?? this.config.temperature ?? 0.7,
        stream: true,
      })
    )

    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta?.content
      if (delta) yield delta
    }
  }

  async isHealthy(): Promise<boolean> {
    try {
      await this.client.models.list()
      return true
    } catch {
      return false
    }
  }

  async listModels(): Promise<string[]> {
    const list = await this.client.models.list()
    return list.data.map(m => m.id)
  }
}
```

## Step 4 — Ollama Provider (ollama-provider.ts)

Local fallback — free, offline, no API key, no rate limits.
Copilot rate limit hit → circuit opens → ProviderManager routes here automatically.

```typescript
class OllamaProvider extends BaseProvider {
  private client: Ollama

  constructor(config: ProviderConfig) {
    super(config)
    this.client = new Ollama({
      host: config.baseUrl ?? 'http://localhost:11434',
    })
  }

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const start = Date.now()
    const model = request.modelOverride ?? this.config.model
    const messages = this.buildMessages(request)

    const response = await this.breaker.execute(() =>
      this.client.chat({
        model,
        messages,
        options: {
          num_predict: request.maxTokens  ?? this.config.maxTokens  ?? 4096,
          temperature: request.temperature ?? this.config.temperature ?? 0.7,
        },
      })
    )

    const tokensUsed = {
      prompt:     response.prompt_eval_count ?? 0,
      completion: response.eval_count        ?? 0,
      total:     (response.prompt_eval_count ?? 0) + (response.eval_count ?? 0),
    }

    return {
      content:   response.message.content,
      model,
      provider:  this.config.name,
      tokensUsed,
      costUsd:   0,   // Ollama is always free
      latency:   Date.now() - start,
    }
  }

  // Streaming
  async *stream(request: CompletionRequest): AsyncGenerator<string> {
    const model = request.modelOverride ?? this.config.model
    const messages = this.buildMessages(request)

    const generator = await this.client.chat({
      model,
      messages,
      stream: true,
    })

    for await (const chunk of generator) {
      if (chunk.message.content) yield chunk.message.content
    }
  }

  async isHealthy(): Promise<boolean> {
    try {
      await this.client.list()
      return true
    } catch {
      return false
    }
  }

  async listModels(): Promise<string[]> {
    const list = await this.client.list()
    return list.models.map(m => m.name)
  }
}
```

## Step 5 — Multi-Model Router (multi-model-router.ts)

Routes each task to the optimal model. Works with the per-request model override pattern —
`ProviderManager` calls `selectModel(taskType)` and passes the result as `modelOverride`
into the provider's `complete()`. No config mutation.

```typescript
type TaskType = 'code' | 'test' | 'review' | 'docs' | 'research' | 'security' | 'general'

class MultiModelRouter {
  // Default routing table — maps task type to best model
  //
  // Why Claude for code/review/security?
  //   Claude Sonnet 4.6 consistently outperforms GPT-4o on reasoning-heavy
  //   coding tasks in benchmarks (SWE-bench, HumanEval). Since you have it
  //   in your Copilot subscription at no extra cost, use it.
  //
  // Why Claude Haiku for test/docs/general?
  //   Haiku 4.5 is extremely fast and cheap — great for high-volume,
  //   simpler tasks where you don't need deep reasoning.
  //
  // IMPORTANT: Verify model IDs match your Copilot subscription by calling
  //   provider.listModels() — IDs below may differ slightly from UI names.
  private routingTable: Map<TaskType, string> = new Map([
    ['code',     'claude-sonnet-4-6'],  // best reasoning for code generation
    ['test',     'claude-haiku-4-5'],   // fast + cheap for test writing
    ['review',   'claude-sonnet-4-6'],  // deep reasoning for code review
    ['docs',     'claude-haiku-4-5'],   // fast for documentation
    ['research', 'claude-sonnet-4-6'],  // broad knowledge + reasoning
    ['security', 'claude-sonnet-4-6'],  // best for security analysis
    ['general',  'claude-haiku-4-5'],   // default fast+cheap model
  ])

  // Performance stats per (taskType, model) — used to update routing
  private stats: Map<string, { successes: number; failures: number; avgLatency: number }>

  // Select best model for a given task type
  // Returns the model from routing table, or provider default if taskType is undefined
  selectModel(taskType: TaskType | undefined, providerDefault: string): string {
    if (!taskType) return providerDefault
    return this.routingTable.get(taskType) ?? providerDefault
  }

  // Called after each completion to update routing performance
  // If a model consistently fails or is slow for a task type, router can adapt
  updateRoute(taskType: TaskType, model: string, success: boolean, latency: number): void {
    const key = `${taskType}:${model}`
    const stat = this.stats.get(key) ?? { successes: 0, failures: 0, avgLatency: 0 }

    if (success) {
      stat.successes++
      stat.avgLatency = (stat.avgLatency + latency) / 2
    } else {
      stat.failures++
      // If failure rate > 50%, fall back to Haiku (fast, reliable) for this task type
      if (stat.failures / (stat.successes + stat.failures) > 0.5) {
        this.routingTable.set(taskType, 'claude-haiku-4-5')
      }
    }

    this.stats.set(key, stat)
  }

  getRoutingTable(): Record<string, string> {
    return Object.fromEntries(this.routingTable)
  }
}
```

## Step 6 — Token Optimizer (token-optimizer.ts)

Minimize token usage without losing quality. Buddy-specific — Ruflo doesn't have this separately.

```typescript
class TokenOptimizer {
  // Rough token count: ~4 chars per token (GPT rule of thumb)
  estimateTokens(text: string): number {
    return Math.ceil(text.length / 4)
  }

  // Hard-trim context to fit within maxTokens
  // Keeps the end (most recent) by default — most relevant for code context
  trimContext(context: string, maxTokens: number): string {
    const maxChars = maxTokens * 4
    if (context.length <= maxChars) return context
    return '...[trimmed]...\n' + context.slice(context.length - maxChars)
  }

  // Select the most relevant memories within a token budget
  // memories should already be ranked by similarity score
  selectRelevantMemories(
    memories: Array<{ content: string; score?: number }>,
    budget: number
  ): typeof memories {
    const selected: typeof memories = []
    let used = 0

    for (const m of memories) {
      const cost = this.estimateTokens(m.content)
      if (used + cost > budget) break
      selected.push(m)
      used += cost
    }

    return selected
  }

  // Build a context string from memories within budget
  buildContext(
    memories: Array<{ content: string; type: string }>,
    budget: number
  ): string {
    const selected = this.selectRelevantMemories(memories, budget)
    return selected.map(m => `[${m.type}] ${m.content}`).join('\n')
  }
}
```

## Step 7 — Provider Manager (provider-manager.ts)

Main entry point. Handles:
- Priority-based failover (try OpenAI first, fall to Ollama)
- Per-request model override via MultiModelRouter
- Health check cache (30s TTL — avoids hammering `/models` on every request)
- Response cache for identical requests (same task + model → cache hit)
- Routing table updates after each completion

```typescript
class ProviderManager {
  private providers: BaseProvider[]                         // sorted by priority
  private healthCache: Map<string, ProviderHealth>          // 30s TTL
  private responseCache: Map<string, { response: CompletionResponse; expiresAt: number }>
  private router: MultiModelRouter
  private HEALTH_TTL    = 30_000   // 30 seconds
  private RESPONSE_TTL  = 60_000   // 60 seconds

  constructor(configs: ProviderConfig[]) {
    this.providers = configs
      .sort((a, b) => a.priority - b.priority)
      .map(c => this.createProvider(c))
    this.router = new MultiModelRouter()
    this.healthCache = new Map()
    this.responseCache = new Map()
  }

  // Complete with automatic failover + per-request model routing
  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    // Response cache — skip API call for identical requests
    const cacheKey = this.cacheKey(request)
    const cached = this.responseCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.response, cached: true }
    }

    const errors: Error[] = []

    for (const provider of this.providers) {
      // Skip if circuit is open or health check fails
      if (!(await this.isHealthy(provider))) continue

      // Per-request model selection via router
      const modelOverride = this.router.selectModel(
        request.taskType,
        provider.getModel()
      )

      const start = Date.now()
      try {
        const result = await provider.complete({ ...request, modelOverride })

        // Update router with performance data
        if (request.taskType) {
          this.router.updateRoute(request.taskType, modelOverride, true, result.latency)
        }

        // Cache response
        this.responseCache.set(cacheKey, {
          response: result,
          expiresAt: Date.now() + this.RESPONSE_TTL,
        })

        return result

      } catch (error) {
        errors.push(error as Error)
        if (request.taskType) {
          this.router.updateRoute(request.taskType, modelOverride, false, Date.now() - start)
        }
        // Try next provider
        continue
      }
    }

    throw new Error(`All providers failed:\n${errors.map(e => `  - ${e.message}`).join('\n')}`)
  }

  // Streaming — picks first healthy provider and streams
  async *stream(request: CompletionRequest): AsyncGenerator<string> {
    for (const provider of this.providers) {
      if (!(await this.isHealthy(provider))) continue

      const modelOverride = this.router.selectModel(request.taskType, provider.getModel())

      try {
        yield* provider.stream({ ...request, modelOverride })
        return
      } catch {
        continue
      }
    }

    throw new Error('All providers failed for streaming')
  }

  // Health check with 30s cache
  async isHealthy(provider: BaseProvider): Promise<boolean> {
    if (provider.getCircuitState() === 'open') return false

    const cached = this.healthCache.get(provider.getName())
    if (cached && Date.now() - cached.lastChecked.getTime() < this.HEALTH_TTL) {
      return cached.healthy
    }

    const start = Date.now()
    const healthy = await provider.isHealthy()
    this.healthCache.set(provider.getName(), {
      name: provider.getName(),
      healthy,
      latency: Date.now() - start,
      lastChecked: new Date(),
      circuitState: provider.getCircuitState() as ProviderHealth['circuitState'],
    })

    return healthy
  }

  // Get status of all providers
  async getHealthStatus(): Promise<ProviderHealth[]> {
    return Promise.all(
      this.providers.map(async p => {
        const healthy = await this.isHealthy(p)
        return this.healthCache.get(p.getName()) ?? {
          name: p.getName(), healthy, lastChecked: new Date(),
          circuitState: p.getCircuitState() as ProviderHealth['circuitState'],
        }
      })
    )
  }

  // Get total cost across all providers this session
  getTotalCostUsd(): number {
    return this.providers.reduce((sum, p) => sum + p.getTotalCostUsd(), 0)
  }

  getProvider(name: string): BaseProvider | undefined {
    return this.providers.find(p => p.getName() === name)
  }

  private createProvider(config: ProviderConfig): BaseProvider {
    switch (config.type) {
      case 'openai': return new OpenAIProvider(config)
      case 'ollama': return new OllamaProvider(config)
      default: throw new Error(`Unknown provider type: ${config.type}`)
    }
  }

  private cacheKey(req: CompletionRequest): string {
    return `${req.taskType ?? 'none'}:${req.task.slice(0, 100)}`
  }
}
```

## Default Configuration

```typescript
const DEFAULT_PROVIDERS: ProviderConfig[] = [
  {
    name: 'copilot',
    type: 'openai',
    // GitHub Token for Copilot subscription (covers all models — GPT + Claude)
    // Or use OPENAI_API_KEY for direct OpenAI (GPT only, billed per token)
    apiKey:   process.env.GITHUB_TOKEN ?? process.env.OPENAI_API_KEY,
    // Copilot proxy — this is what makes Claude work through the openai npm package
    // All your subscribed models (GPT-4.1, Claude Sonnet 4.6, Haiku 4.5, etc.)
    // are accessible at this single endpoint
    baseUrl:  process.env.GITHUB_COPILOT_API_URL ?? 'https://api.githubcopilot.com',
    // Default model — only used when taskType is undefined (MultiModelRouter overrides this)
    model:    'claude-sonnet-4-6',
    priority: 1,              // tried first
    maxTokens:   4096,
    temperature: 0.7,
  },
  {
    name: 'ollama-local',
    type: 'ollama',
    baseUrl:  'http://localhost:11434',
    // Best local code model — activates automatically when Copilot circuit opens
    model:    'codellama',
    priority: 2,              // fallback when Copilot rate limits hit
    maxTokens:   4096,
    temperature: 0.7,
  },
]
```

### Environment Variables

| Variable | Purpose |
|---|---|
| `GITHUB_TOKEN` | GitHub personal access token — Copilot subscription auth (covers ALL models) |
| `GITHUB_COPILOT_API_URL` | Copilot proxy URL — default: `https://api.githubcopilot.com` |
| `OPENAI_API_KEY` | Direct OpenAI API key — only if bypassing Copilot (billed per token) |

### Verify your available model IDs

Run this once to see your exact model identifiers from the Copilot API:

```bash
# Quick check — lists all models your token can access
curl https://api.githubcopilot.com/models \
  -H "Authorization: Bearer $GITHUB_TOKEN" \
  -H "Copilot-Integration-Id: vscode-chat" | jq '[.data[].id]'
```

Use those IDs in the `MultiModelRouter` routing table.

## Testing Phase 11

```typescript
// Test OpenAI provider with model override (per-request routing)
const openai = new OpenAIProvider({ name: 'test', type: 'openai', model: 'gpt-4o', priority: 1 })
const result = await openai.complete({ task: 'say hello in one word', modelOverride: 'gpt-4o-mini' })
assert(result.content.length > 0)
assert(result.model === 'gpt-4o-mini')         // override took effect
assert(result.tokensUsed.total > 0)
assert(result.costUsd > 0)                     // cost tracked

// Test streaming
let streamed = ''
for await (const chunk of openai.stream({ task: 'count to 3' })) {
  streamed += chunk
}
assert(streamed.length > 0)

// Test circuit breaker opens after failures
const bad = new OpenAIProvider({ name: 'bad', type: 'openai', apiKey: 'invalid', model: 'gpt-4o', priority: 1 })
for (let i = 0; i < 5; i++) {
  await bad.complete({ task: 'test' }).catch(() => {})
}
assert(bad.getCircuitState() === 'open')       // circuit opened after 5 failures

// Test Ollama health (requires Ollama running)
const ollama = new OllamaProvider({ name: 'ollama', type: 'ollama', model: 'llama3', priority: 2 })
const healthy = await ollama.isHealthy()
// healthy = true if Ollama is running, false otherwise (safe to fail)

// Test failover: bad OpenAI → fallback to Ollama
const manager = new ProviderManager([
  { name: 'bad',    type: 'openai', apiKey: 'invalid', model: 'gpt-4o',  priority: 1 },
  { name: 'ollama', type: 'ollama',                    model: 'llama3',  priority: 2 },
])
const result2 = await manager.complete({ task: 'hello', taskType: 'general' })
assert(result2.provider === 'ollama')          // fell over to Ollama

// Discover your exact model IDs from Copilot (run once on startup)
const provider = new OpenAIProvider(DEFAULT_PROVIDERS[0])
const availableModels = await provider.listModels()
console.log('Copilot models:', availableModels)
// Expected: ['gpt-4.1', 'gpt-4o', 'claude-sonnet-4-6', 'claude-sonnet-4-5',
//            'claude-haiku-4-5', 'o3-mini', ...]

// Test MultiModelRouter picks Claude models per task type
const router = new MultiModelRouter()
assert(router.selectModel('code',     'gpt-4o') === 'claude-sonnet-4-6')
assert(router.selectModel('test',     'gpt-4o') === 'claude-haiku-4-5')
assert(router.selectModel('docs',     'gpt-4o') === 'claude-haiku-4-5')
assert(router.selectModel('security', 'gpt-4o') === 'claude-sonnet-4-6')

// Test parallel: 3 different task types fire simultaneously (all through Copilot proxy)
const pm = new ProviderManager(DEFAULT_PROVIDERS)
const [codeResult, testResult, docsResult] = await Promise.all([
  pm.complete({ task: 'write a function', taskType: 'code' }),
  pm.complete({ task: 'write a test',     taskType: 'test' }),
  pm.complete({ task: 'write docs',       taskType: 'docs' }),
])
assert(codeResult.model === 'claude-sonnet-4-6')  // code → Sonnet 4.6
assert(testResult.model === 'claude-haiku-4-5')   // test → Haiku 4.5
assert(docsResult.model === 'claude-haiku-4-5')   // docs → Haiku 4.5

// All go through ONE provider (copilot) — same baseURL, different model names
assert(codeResult.provider === 'copilot')
assert(testResult.provider === 'copilot')
assert(docsResult.provider === 'copilot')
```

## Acceptance Criteria

- [ ] OpenAI provider works with valid API key / GitHub Token
- [ ] Ollama provider works when Ollama is running locally
- [ ] Failover: OpenAI fails → Ollama is tried automatically
- [ ] Circuit breaker opens after 5 consecutive failures
- [ ] Circuit breaker tries recovery after 60s (half-open state)
- [ ] `taskType: 'code'` → `gpt-4o`, `taskType: 'test'` → `gpt-4o-mini` (per router table)
- [ ] `modelOverride` in CompletionRequest bypasses router entirely
- [ ] Streaming works for both providers (`stream()` yields chunks)
- [ ] Tool calling works (tools/toolCalls fields populated in response)
- [ ] Cost tracking: `result.costUsd` > 0 for OpenAI, = 0 for Ollama
- [ ] Health check uses 30s cache (no repeated `/models` calls)
- [ ] Response cache: same task + taskType within 60s → `cached: true`
- [ ] `getTotalCostUsd()` accumulates across all completions this session
- [ ] `Promise.all()` parallel completions work — 3 agents simultaneously
- [ ] All tests pass

## Next Phase

Once Phase 11 is complete → [Phase 12: Plugin System](phase-12-plugins.md)
