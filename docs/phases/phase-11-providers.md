# Phase 11 — Providers

## Goal
Build the multi-LLM provider system with Copilot/OpenAI as primary and Ollama as local fallback, with automatic failover.

## What You're Building

```
src/providers/
├── provider-manager.ts
├── base-provider.ts
├── openai-provider.ts
├── ollama-provider.ts
├── multi-model-router.ts
├── token-optimizer.ts
└── types.ts
```

## Dependencies

```bash
pnpm add openai ollama
```

## Step 1 — Types (types.ts)

```typescript
interface ProviderConfig {
  name: string
  type: 'openai' | 'ollama' | 'anthropic' | 'google'
  apiKey?: string
  baseUrl?: string
  model: string
  maxTokens?: number
  temperature?: number
  timeout?: number
  priority: number  // lower = tried first
}

interface CompletionRequest {
  system?: string       // system prompt
  context?: string      // injected context (memories, patterns)
  task: string          // user message / task
  maxTokens?: number
  temperature?: number
  stream?: boolean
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
  latency: number
  cached?: boolean
}

interface ProviderHealth {
  name: string
  healthy: boolean
  latency?: number
  error?: string
  lastChecked: Date
}
```

## Step 2 — Base Provider (base-provider.ts)

```typescript
abstract class BaseProvider {
  constructor(protected config: ProviderConfig)

  abstract complete(request: CompletionRequest): Promise<CompletionResponse>
  abstract isHealthy(): Promise<boolean>
  abstract listModels(): Promise<string[]>

  getName(): string { return this.config.name }
  getModel(): string { return this.config.model }
  getPriority(): number { return this.config.priority }

  protected buildMessages(request: CompletionRequest): Message[] {
    const messages: Message[] = []

    if (request.system) {
      messages.push({ role: 'system', content: request.system })
    }

    if (request.context) {
      messages.push({
        role: 'system',
        content: `Relevant context from memory:\n${request.context}`
      })
    }

    messages.push({ role: 'user', content: request.task })
    return messages
  }
}
```

## Step 3 — OpenAI Provider (openai-provider.ts)

Primary provider — works with Copilot (OpenAI-compatible API):

```typescript
class OpenAIProvider extends BaseProvider {
  private client: OpenAI

  constructor(config: ProviderConfig) {
    super(config)
    this.client = new OpenAI({
      apiKey: config.apiKey || process.env.OPENAI_API_KEY,
      baseURL: config.baseUrl,  // can point to Copilot endpoint
    })
  }

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const start = Date.now()
    const messages = this.buildMessages(request)

    const response = await this.client.chat.completions.create({
      model: this.config.model,  // e.g. 'gpt-4o', 'gpt-4o-mini'
      messages,
      max_tokens: request.maxTokens || this.config.maxTokens || 4096,
      temperature: request.temperature ?? this.config.temperature ?? 0.7,
    })

    return {
      content: response.choices[0].message.content || '',
      model: response.model,
      provider: this.config.name,
      tokensUsed: {
        prompt: response.usage?.prompt_tokens || 0,
        completion: response.usage?.completion_tokens || 0,
        total: response.usage?.total_tokens || 0,
      },
      latency: Date.now() - start,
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
}
```

## Step 4 — Ollama Provider (ollama-provider.ts)

Local fallback — free, offline, no API key:

```typescript
class OllamaProvider extends BaseProvider {
  private client: Ollama

  constructor(config: ProviderConfig) {
    super(config)
    this.client = new Ollama({
      host: config.baseUrl || 'http://localhost:11434'
    })
  }

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const start = Date.now()
    const messages = this.buildMessages(request)

    const response = await this.client.chat({
      model: this.config.model,  // e.g. 'codellama', 'llama3', 'mistral'
      messages,
      options: {
        num_predict: request.maxTokens || 4096,
        temperature: request.temperature ?? 0.7,
      }
    })

    return {
      content: response.message.content,
      model: this.config.model,
      provider: 'ollama',
      tokensUsed: {
        prompt: response.prompt_eval_count || 0,
        completion: response.eval_count || 0,
        total: (response.prompt_eval_count || 0) + (response.eval_count || 0),
      },
      latency: Date.now() - start,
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
    const models = await this.client.list()
    return models.models.map(m => m.name)
  }
}
```

## Step 5 — Multi-Model Router (multi-model-router.ts)

Routes tasks to the best model based on task type:

```typescript
class MultiModelRouter {
  // Task type → preferred model mapping
  private routingTable: Map<TaskType, string> = new Map([
    ['code',     'gpt-4o'],           // best for coding
    ['test',     'gpt-4o-mini'],      // cheaper for tests
    ['review',   'gpt-4o'],           // needs reasoning
    ['docs',     'gpt-4o-mini'],      // cheaper for docs
    ['research', 'gpt-4o'],           // needs knowledge
    ['security', 'gpt-4o'],           // needs reasoning
    ['general',  'gpt-4o-mini'],      // default cheap model
  ])

  // Select best model for task type
  selectModel(taskType: TaskType): string

  // Update routing based on performance
  updateRoute(taskType: TaskType, model: string, success: boolean, latency: number): void
}
```

## Step 6 — Token Optimizer (token-optimizer.ts)

Minimize token usage without losing quality:

```typescript
class TokenOptimizer {
  // Trim context to fit within token budget
  trimContext(context: string, maxTokens: number): string

  // Summarize long context
  async summarizeContext(context: string, targetTokens: number): Promise<string>

  // Estimate token count (rough approximation)
  estimateTokens(text: string): number

  // Select most relevant memories within token budget
  selectRelevantMemories(memories: Memory[], query: string, budget: number): Memory[]
}
```

## Step 7 — Provider Manager (provider-manager.ts)

Main entry point with failover:

```typescript
class ProviderManager {
  private providers: BaseProvider[]
  private healthCache: Map<string, ProviderHealth>

  constructor(configs: ProviderConfig[]) {
    // Sort by priority
    this.providers = configs
      .sort((a, b) => a.priority - b.priority)
      .map(c => this.createProvider(c))
  }

  // Complete with automatic failover
  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const errors: Error[] = []

    for (const provider of this.providers) {
      try {
        // Check health cache
        if (!await this.isHealthy(provider)) continue

        const result = await provider.complete(request)
        return result

      } catch (error) {
        errors.push(error as Error)
        // Try next provider
        continue
      }
    }

    throw new Error(`All providers failed: ${errors.map(e => e.message).join(', ')}`)
  }

  // Check provider health (cached for 30s)
  async isHealthy(provider: BaseProvider): Promise<boolean>

  // Get all provider health statuses
  async getHealthStatus(): Promise<ProviderHealth[]>

  // Get provider by name
  getProvider(name: string): BaseProvider | undefined

  private createProvider(config: ProviderConfig): BaseProvider {
    switch (config.type) {
      case 'openai': return new OpenAIProvider(config)
      case 'ollama': return new OllamaProvider(config)
      default: throw new Error(`Unknown provider type: ${config.type}`)
    }
  }
}
```

## Default Configuration

```typescript
const DEFAULT_PROVIDERS: ProviderConfig[] = [
  {
    name: 'copilot',
    type: 'openai',
    apiKey: process.env.OPENAI_API_KEY,
    model: 'gpt-4o',
    priority: 1,  // try first
    maxTokens: 4096,
    temperature: 0.7,
  },
  {
    name: 'ollama-codellama',
    type: 'ollama',
    baseUrl: 'http://localhost:11434',
    model: 'codellama',
    priority: 2,  // fallback
    maxTokens: 4096,
    temperature: 0.7,
  },
]
```

## Testing Phase 11

```typescript
// Test OpenAI provider
const openai = new OpenAIProvider({ name: 'test', type: 'openai', model: 'gpt-4o-mini', priority: 1 })
const result = await openai.complete({ task: 'say hello in one word' })
assert(result.content.length > 0)
assert(result.tokensUsed.total > 0)

// Test Ollama provider (requires Ollama running locally)
const ollama = new OllamaProvider({ name: 'ollama', type: 'ollama', model: 'llama3', priority: 2 })
const healthy = await ollama.isHealthy()
// healthy = true if Ollama is running

// Test failover
const manager = new ProviderManager([
  { name: 'bad', type: 'openai', apiKey: 'invalid', model: 'gpt-4o', priority: 1 },
  { name: 'ollama', type: 'ollama', model: 'llama3', priority: 2 },
])
// Should fail over to Ollama when OpenAI fails
const result2 = await manager.complete({ task: 'hello' })
assert(result2.provider === 'ollama')
```

## Acceptance Criteria

- [ ] OpenAI provider works with valid API key
- [ ] Ollama provider works when Ollama is running locally
- [ ] Failover works: if primary fails, secondary is tried
- [ ] Multi-model router selects correct model per task type
- [ ] Token optimizer trims context to fit budget
- [ ] Health check caches results for 30s
- [ ] All tests pass

## Next Phase

Once Phase 11 is complete → [Phase 12: Plugin System](phase-12-plugins.md)
