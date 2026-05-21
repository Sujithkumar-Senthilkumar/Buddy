/**
 * Buddy MCP — Tool Registry
 *
 * Map-based O(1) tool lookup with Zod input validation,
 * category/tag indexing, and execution metrics.
 */

import { EventEmitter } from 'events';
import type {
  MCPTool,
  ToolContext,
  ToolCallResult,
  ToolRegistrationOptions,
  ILogger,
} from './types.js';

interface ToolMetadata {
  tool: MCPTool;
  registeredAt: Date;
  callCount: number;
  lastCalledAt?: Date;
  avgExecutionMs: number;
  errorCount: number;
}

interface CacheEntry {
  result: unknown;
  expiresAt: number;
}

export class ToolRegistry extends EventEmitter {
  private readonly tools = new Map<string, ToolMetadata>();
  private readonly categoryIndex = new Map<string, Set<string>>();
  private readonly tagIndex = new Map<string, Set<string>>();
  private readonly cache = new Map<string, CacheEntry>();

  private totalRegistrations = 0;
  private totalExecutions = 0;
  private defaultContext?: ToolContext;

  constructor(private readonly logger: ILogger) {
    super();
  }

  // ---------------------------------------------------------------------------
  // Registration
  // ---------------------------------------------------------------------------

  register(tool: MCPTool, options: ToolRegistrationOptions = {}): boolean {
    if (this.tools.has(tool.name) && !options.override) {
      this.logger.warn('Tool already registered (use override=true to replace)', { name: tool.name });
      return false;
    }

    if (!tool.name || !tool.description || !tool.handler) {
      this.logger.error('Tool registration failed: missing name, description or handler', { name: tool.name });
      return false;
    }

    const meta: ToolMetadata = {
      tool,
      registeredAt: new Date(),
      callCount: 0,
      avgExecutionMs: 0,
      errorCount: 0,
    };

    this.tools.set(tool.name, meta);

    // Category index
    if (tool.category) {
      if (!this.categoryIndex.has(tool.category)) this.categoryIndex.set(tool.category, new Set());
      this.categoryIndex.get(tool.category)!.add(tool.name);
    }

    // Tag index
    for (const tag of tool.tags ?? []) {
      if (!this.tagIndex.has(tag)) this.tagIndex.set(tag, new Set());
      this.tagIndex.get(tag)!.add(tool.name);
    }

    this.totalRegistrations++;
    this.emit('tool:registered', { name: tool.name });
    return true;
  }

  registerMany(tools: MCPTool[]): { registered: number; failed: string[] } {
    const failed: string[] = [];
    let registered = 0;
    for (const tool of tools) {
      if (this.register(tool)) registered++;
      else failed.push(tool.name);
    }
    return { registered, failed };
  }

  unregister(name: string): boolean {
    const meta = this.tools.get(name);
    if (!meta) return false;

    this.tools.delete(name);

    // Clean up indexes
    const cat = meta.tool.category;
    if (cat) this.categoryIndex.get(cat)?.delete(name);
    for (const tag of meta.tool.tags ?? []) this.tagIndex.get(tag)?.delete(name);

    this.emit('tool:unregistered', { name });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Lookup
  // ---------------------------------------------------------------------------

  getTool(name: string): MCPTool | undefined {
    return this.tools.get(name)?.tool;
  }

  hasTool(name: string): boolean {
    return this.tools.has(name);
  }

  listTools(filter?: { category?: string; tags?: string[] }): MCPTool[] {
    if (!filter) return [...this.tools.values()].map((m) => m.tool);

    let names: Set<string> | null = null;

    if (filter.category) {
      names = new Set(this.categoryIndex.get(filter.category) ?? []);
    }

    if (filter.tags?.length) {
      for (const tag of filter.tags) {
        const tagSet = this.tagIndex.get(tag) ?? new Set<string>();
        if (names === null) {
          names = new Set(tagSet);
        } else {
          for (const n of names) { if (!tagSet.has(n)) names.delete(n); }
        }
      }
    }

    if (names === null) return [...this.tools.values()].map((m) => m.tool);
    return [...names].map((n) => this.tools.get(n)!.tool).filter(Boolean);
  }

  getToolsForMCP(): Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> {
    return this.listTools().map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
  }

  // ---------------------------------------------------------------------------
  // Execution
  // ---------------------------------------------------------------------------

  async execute(name: string, input: unknown, context?: ToolContext): Promise<ToolCallResult> {
    const meta = this.tools.get(name);
    if (!meta) {
      return {
        content: [{ type: 'text', text: `Tool not found: ${name}` }],
        isError: true,
      };
    }

    const ctx = context ?? this.defaultContext;

    // TTL cache check for cacheable tools
    if (meta.tool.cacheable) {
      const cacheKey = `${name}:${JSON.stringify(input)}`;
      const cached = this.cache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        const text = typeof cached.result === 'string' ? cached.result : JSON.stringify(cached.result, null, 2);
        return { content: [{ type: 'text', text }] };
      }
    }

    const start = performance.now();
    this.totalExecutions++;
    meta.callCount++;
    meta.lastCalledAt = new Date();

    try {
      const result = await meta.tool.handler(input, ctx);
      const elapsed = performance.now() - start;

      // Rolling average
      meta.avgExecutionMs = (meta.avgExecutionMs * (meta.callCount - 1) + elapsed) / meta.callCount;

      // Store in cache if cacheable
      if (meta.tool.cacheable) {
        const ttl = meta.tool.cacheTTL ?? 10_000;
        const cacheKey = `${name}:${JSON.stringify(input)}`;
        this.cache.set(cacheKey, { result, expiresAt: Date.now() + ttl });
      }

      this.emit('tool:completed', { name, elapsed });
      const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
      return { content: [{ type: 'text', text }] };
    } catch (err) {
      meta.errorCount++;
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error('Tool execution failed', { name, error: message });
      this.emit('tool:error', { name, error: message });
      return {
        content: [{ type: 'text', text: `Tool error: ${message}` }],
        isError: true,
      };
    }
  }

  clearCache(): void {
    this.cache.clear();
  }

  purgeStaleCacheEntries(): void {
    const now = Date.now();
    for (const [key, entry] of this.cache) {
      if (entry.expiresAt <= now) this.cache.delete(key);
    }
  }

  setDefaultContext(context: ToolContext): void {
    this.defaultContext = context;
  }

  // ---------------------------------------------------------------------------
  // Stats
  // ---------------------------------------------------------------------------

  getStats(): Record<string, unknown> {
    return {
      totalTools: this.tools.size,
      totalRegistrations: this.totalRegistrations,
      totalExecutions: this.totalExecutions,
      categories: [...this.categoryIndex.keys()],
      tools: [...this.tools.entries()].map(([name, m]) => ({
        name,
        category: m.tool.category,
        callCount: m.callCount,
        errorCount: m.errorCount,
        avgExecutionMs: Math.round(m.avgExecutionMs * 100) / 100,
      })),
    };
  }
}

export function createToolRegistry(logger: ILogger): ToolRegistry {
  return new ToolRegistry(logger);
}
