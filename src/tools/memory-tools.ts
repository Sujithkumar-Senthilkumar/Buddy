/**
 * Buddy MCP Tools — Memory Tools
 *
 * Tool group 3: memory/store, memory/search, memory/list, memory/delete
 *
 * Phase 2: lightweight JSON file store at .buddy/memory/store.json
 * Wired to real SQLite + LanceDB hybrid backend in Phase 6.
 * Wired to real embeddings + semantic search in Phase 7.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { MCPTool } from '../mcp/types.js';

// ============================================================================
// Storage
// ============================================================================

const MEM_DIR  = '.buddy/memory';
const MEM_FILE = 'store.json';

export type MemoryType = 'fact' | 'decision' | 'code' | 'error' | 'pattern';

export interface MemoryEntry {
  id: string;
  content: string;
  type: MemoryType;
  namespace: string;
  agentId?: string;
  metadata?: Record<string, unknown>;
  embedding?: number[];  // populated in Phase 7
  createdAt: string;
  accessCount: number;
  lastAccessedAt: string;
}

interface MemoryStore {
  entries: Record<string, MemoryEntry>;
  version: string;
}

function memDir():  string { return resolve(MEM_DIR); }
function memPath(): string { return join(memDir(), MEM_FILE); }

function ensureDir(): void {
  if (!existsSync(memDir())) mkdirSync(memDir(), { recursive: true });
}

function load(): MemoryStore {
  try {
    if (existsSync(memPath())) {
      return JSON.parse(readFileSync(memPath(), 'utf-8')) as MemoryStore;
    }
  } catch { /* fall through */ }
  return { entries: {}, version: '1.0.0' };
}

function save(store: MemoryStore): void {
  ensureDir();
  writeFileSync(memPath(), JSON.stringify(store, null, 2), 'utf-8');
}

// ============================================================================
// Validation
// ============================================================================

const VALID_TYPES: MemoryType[] = ['fact', 'decision', 'code', 'error', 'pattern'];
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

/**
 * Phase 2 stub: basic keyword similarity score (0–1).
 * Phase 7 replaces this with real cosine similarity over 384-dim embeddings.
 */
function keywordScore(content: string, query: string): number {
  const qWords = query.toLowerCase().split(/\s+/).filter(Boolean);
  const cLower = content.toLowerCase();
  if (qWords.length === 0) return 0;
  const hits = qWords.filter(w => cLower.includes(w)).length;
  return hits / qWords.length;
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
      const type      = (inp.type && VALID_TYPES.includes(inp.type as MemoryType))
        ? (inp.type as MemoryType)
        : 'fact';
      const agentId   = inp.agentId != null ? assertString(inp.agentId, 'agentId') : undefined;

      // Deterministic ID from content hash so duplicates overwrite cleanly
      const id  = `mem-${createHash('sha256').update(namespace + content).digest('hex').slice(0, 12)}`;
      const now = new Date().toISOString();

      const store = load();

      const existing = store.entries[id];
      const entry: MemoryEntry = {
        id,
        content,
        type,
        namespace,
        agentId,
        metadata: inp.metadata as Record<string, unknown> | undefined,
        createdAt:       existing?.createdAt ?? now,
        accessCount:     existing?.accessCount ?? 0,
        lastAccessedAt:  now,
      };

      store.entries[id] = entry;
      save(store);

      return {
        id,
        namespace,
        type,
        contentLength: content.length,
        storedAt: now,
        embedding: { note: 'Real embeddings available in Phase 7', dimensions: 384 },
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
      const inp   = input as Record<string, unknown>;
      const query = assertQuery(inp.query);
      const ns    = inp.namespace != null ? assertNamespace(inp.namespace) : null;
      const topK  = typeof inp.topK === 'number' ? Math.min(50, Math.max(1, inp.topK)) : 5;
      const thresh = typeof inp.threshold === 'number' ? inp.threshold : 0.1;

      const store = load();
      let entries = Object.values(store.entries);

      if (ns)       entries = entries.filter(e => e.namespace === ns);
      if (inp.type) entries = entries.filter(e => e.type === inp.type);

      const scored = entries
        .map(e => ({ entry: e, score: keywordScore(e.content, query) }))
        .filter(r => r.score >= thresh)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);

      // Update access counts
      const now = new Date().toISOString();
      for (const { entry } of scored) {
        store.entries[entry.id].accessCount++;
        store.entries[entry.id].lastAccessedAt = now;
      }
      if (scored.length > 0) save(store);

      return {
        results: scored.map(({ entry, score }) => ({
          id:        entry.id,
          content:   entry.content,
          type:      entry.type,
          namespace: entry.namespace,
          agentId:   entry.agentId,
          similarity: Math.round(score * 1000) / 1000,
          createdAt: entry.createdAt,
        })),
        total:   scored.length,
        query,
        searchNote: 'Phase 2: keyword matching. Phase 7 upgrades to vector similarity.',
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
      const ns  = inp.namespace != null ? assertNamespace(inp.namespace) : null;
      const lim = typeof inp.limit === 'number' ? Math.min(200, Math.max(1, inp.limit)) : 50;

      const store   = load();
      let entries   = Object.values(store.entries);

      if (ns)         entries = entries.filter(e => e.namespace === ns);
      if (inp.type)   entries = entries.filter(e => e.type     === inp.type);
      if (inp.agentId) entries = entries.filter(e => e.agentId === inp.agentId);

      entries = entries
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, lim);

      return {
        entries: entries.map(e => ({
          id:        e.id,
          content:   e.content.slice(0, 200) + (e.content.length > 200 ? '…' : ''),
          type:      e.type,
          namespace: e.namespace,
          agentId:   e.agentId,
          accessCount: e.accessCount,
          createdAt: e.createdAt,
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

      const store = load();
      if (!store.entries[id]) {
        throw new Error(`Memory entry not found: ${id}`);
      }

      const { namespace, type } = store.entries[id];
      delete store.entries[id];
      save(store);

      return { id, namespace, type, deletedAt: new Date().toISOString() };
    },
    category: 'memory',
    tags: ['memory', 'delete'],
  },
];
