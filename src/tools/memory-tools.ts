/**
 * Buddy MCP Tools — Memory Tools
 *
 * Tool group 3: memory/store, memory/search, memory/list, memory/delete
 *
 * Phase 6: wired to real SQLite + LanceDB HybridBackend.
 * Phase 7: real 384-dim ONNX embeddings via EmbeddingService.
 */

import type { MCPTool } from '../mcp/types.js';
import { getHybridBackend, generateMemoryId } from '../memory/index.js';
import type { Memory, MemoryType } from '../memory/index.js';

// ============================================================================
// Backend accessor — lazy init on first use
// ============================================================================

async function backend() {
  const b = getHybridBackend();
  await b.initialize();
  return b;
}

// Re-export types for callers that still import from here
export type { MemoryType };

const VALID_TYPES: MemoryType[] = ['fact', 'decision', 'code', 'error', 'pattern', 'result', 'context'];

// ============================================================================
// Validation
// ============================================================================
const MAX_CONTENT  = 1024 * 1024; // 1 MB
const MAX_QUERY    = 4096;
const MAX_NS       = 128;
const DANGEROUS_RE = /[;&|`$(){}[\]<>!#\\\0]|\.\.[/\\]/;

function assertContent(value: unknown): string {
  if (typeof value !== 'string') throw new Error('content must be a string');
  if (value.length === 0)        throw new Error('content must not be empty');
  if (value.length > MAX_CONTENT) throw new Error(`content exceeds max ${MAX_CONTENT} bytes`);
  return value;
}

function assertNamespace(value: unknown): string {
  if (typeof value !== 'string') throw new Error('namespace must be a string');
  if (value.length > MAX_NS)     throw new Error(`namespace exceeds max ${MAX_NS} chars`);
  if (DANGEROUS_RE.test(value))  throw new Error('namespace contains invalid characters');
  return value;
}

function assertQuery(value: unknown): string {
  if (typeof value !== 'string') throw new Error('query must be a string');
  if (value.length === 0)        throw new Error('query must not be empty');
  if (value.length > MAX_QUERY)  throw new Error(`query exceeds max ${MAX_QUERY} chars`);
  return value;
}

function assertString(value: unknown, field: string, max = 256): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > max)        throw new Error(`${field} exceeds max length ${max}`);
  return value;
}



// ============================================================================
// Tools
// ============================================================================

export const memoryTools: MCPTool[] = [
  // --------------------------------------------------------------------------
  // memory/store
  // --------------------------------------------------------------------------
  {
    name: 'memory/store',
    description:
      'Store a memory entry in Buddy\'s persistent memory system. ' +
      'Memories are searchable across sessions and shared across agents in the same namespace. ' +
      'Types: fact (general knowledge), decision (arch decisions), code (snippets), error (bugs/fixes), pattern (design patterns).',
    inputSchema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          maxLength: 1048576,
          description: 'Content to remember (text, code, decision, etc.)',
        },
        namespace: {
          type: 'string',
          maxLength: 128,
          description: 'Memory namespace for grouping (e.g. "auth-feature", "project"). Default: "default"',
        },
        type: {
          type: 'string',
          enum: VALID_TYPES,
          description: 'Memory type: fact, decision, code, error, pattern. Default: fact',
        },
        agentId: {
          type: 'string',
          description: 'ID of the agent storing this memory (optional)',
        },
        metadata: {
          type: 'object',
          description: 'Extra metadata (tags, source, etc.)',
        },
      },
      required: ['content'],
    },
    handler: async (input) => {
      const inp       = input as Record<string, unknown>;
      const content   = assertContent(inp.content);
      const namespace = inp.namespace != null ? assertNamespace(inp.namespace) : 'default';
      const type: MemoryType = (inp.type && VALID_TYPES.includes(inp.type as MemoryType))
        ? (inp.type as MemoryType)
        : 'fact';
      const agentId = inp.agentId != null ? assertString(inp.agentId, 'agentId') : undefined;

      const memory: Memory = {
        id:        generateMemoryId(),
        content,
        type,
        namespace,
        agentId,
        metadata:  inp.metadata as Record<string, unknown> | undefined,
        timestamp: new Date(),
        tier:      'episodic',
      };

      const b   = await backend();
      const stored = await b.store(memory);
      const now = new Date().toISOString();

      return {
        id:           stored.id,
        namespace,
        type,
        contentLength: content.length,
        storedAt:     now,
        vectorized:   (stored.embedding?.length ?? 0) > 0,
      };
    },
    category: 'memory',
    tags: ['memory', 'store'],
  },

  // --------------------------------------------------------------------------
  // memory/search
  // --------------------------------------------------------------------------
  {
    name: 'memory/search',
    description:
      'Semantic search through Buddy\'s memory system. ' +
      'Returns the most relevant memories for the query. ' +
      'Phase 7 upgrades this to real 384-dim vector similarity search.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          maxLength: 4096,
          description: 'Natural language search query',
        },
        namespace: {
          type: 'string',
          maxLength: 128,
          description: 'Filter by namespace (optional)',
        },
        type: {
          type: 'string',
          enum: VALID_TYPES,
          description: 'Filter by memory type (optional)',
        },
        topK: {
          type: 'number',
          minimum: 1,
          maximum: 50,
          description: 'Number of results to return (default 5)',
        },
        threshold: {
          type: 'number',
          minimum: 0,
          maximum: 1,
          description: 'Minimum similarity threshold 0–1 (default 0.1)',
        },
      },
      required: ['query'],
    },
    handler: async (input) => {
      const inp    = input as Record<string, unknown>;
      const query  = assertQuery(inp.query);
      const ns     = inp.namespace != null ? assertNamespace(inp.namespace) : undefined;
      const topK   = typeof inp.topK === 'number' ? Math.min(50, Math.max(1, inp.topK)) : 5;
      const minSim = typeof inp.threshold === 'number' ? inp.threshold : 0;

      const b       = await backend();
      const results = await b.hybridSearch(query, {
        k:             topK,
        minSimilarity: minSim,
        filter:        ns ? { namespace: ns } : undefined,
      });

      return {
        results: results.map(r => ({
          id:         r.id,
          content:    r.content,
          type:       r.type,
          namespace:  r.namespace,
          agentId:    r.agentId,
          similarity: Math.round(r.similarity * 1000) / 1000,
          timestamp:  r.timestamp.toISOString(),
        })),
        total: results.length,
        query,
      };
    },
    category: 'memory',
    tags: ['memory', 'search', 'semantic'],
  },

  // --------------------------------------------------------------------------
  // memory/list
  // --------------------------------------------------------------------------
  {
    name: 'memory/list',
    description:
      'List memory entries with optional filters. ' +
      'Supports filtering by namespace, type, and agentId.',
    inputSchema: {
      type: 'object',
      properties: {
        namespace: {
          type: 'string',
          maxLength: 128,
          description: 'Filter by namespace (optional)',
        },
        type: {
          type: 'string',
          enum: VALID_TYPES,
          description: 'Filter by memory type (optional)',
        },
        agentId: {
          type: 'string',
          description: 'Filter by agent that stored the memory (optional)',
        },
        limit: {
          type: 'number',
          minimum: 1,
          maximum: 200,
          description: 'Max entries to return (default 50)',
        },
      },
    },
    handler: async (input) => {
      const inp = input as Record<string, unknown>;
      const ns  = inp.namespace != null ? assertNamespace(inp.namespace) : undefined;
      const lim = typeof inp.limit === 'number' ? Math.min(200, Math.max(1, inp.limit)) : 50;

      const b       = await backend();
      const entries = await b.query({
        namespace: ns,
        type:      inp.type && VALID_TYPES.includes(inp.type as MemoryType)
                     ? (inp.type as MemoryType)
                     : undefined,
        agentId:   inp.agentId != null ? assertString(inp.agentId, 'agentId') : undefined,
        limit:     lim,
      });

      return {
        entries: entries.map(e => ({
          id:          e.id,
          content:     e.content.slice(0, 200) + (e.content.length > 200 ? '…' : ''),
          type:        e.type,
          namespace:   e.namespace,
          agentId:     e.agentId,
          accessCount: e.accessCount ?? 0,
          timestamp:   e.timestamp.toISOString(),
        })),
        total: entries.length,
      };
    },
    category: 'memory',
    tags: ['memory', 'list'],
  },

  // --------------------------------------------------------------------------
  // memory/delete
  // --------------------------------------------------------------------------
  {
    name: 'memory/delete',
    description:
      'Delete a memory entry by ID. ' +
      'Use memory/list or memory/search first to find the entry ID.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Memory entry ID to delete',
        },
      },
      required: ['id'],
    },
    handler: async (input) => {
      const inp = input as Record<string, unknown>;
      const id  = assertString(inp.id, 'id', 64);

      const b      = await backend();
      const memory = await b.retrieve(id);
      if (!memory) throw new Error(`Memory entry not found: ${id}`);

      await b.delete(id);

      return {
        id,
        namespace:  memory.namespace,
        type:       memory.type,
        deletedAt:  new Date().toISOString(),
      };
    },
    category: 'memory',
    tags: ['memory', 'delete'],
  },
];
