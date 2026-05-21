# Phase 6 — Memory System

## Goal
Build persistent memory using SQLite (structured) + LanceDB (vector/semantic) combined in a hybrid backend.

## What You're Building

```
src/memory/
├── hybrid-backend.ts
├── sqlite-backend.ts
├── lancedb-backend.ts
├── hnsw-index.ts
├── memory-graph.ts
├── cache-manager.ts
├── consolidator.ts
└── types.ts
```

## Why Hybrid?

| Need | Use |
|---|---|
| Find memory by ID | SQLite (O(1) lookup) |
| Find memories by agent/type/time | SQLite (indexed query) |
| Find memories by meaning/similarity | LanceDB (vector search) |
| "What did we decide about auth?" | LanceDB (semantic) |
| "Show all memories from coder agent" | SQLite (filter) |

## Dependencies

```bash
pnpm add better-sqlite3 @lancedb/lancedb apache-arrow
pnpm add -D @types/better-sqlite3
```

## Step 1 — Types (types.ts)

```typescript
type MemoryType = 'fact' | 'decision' | 'code' | 'error' | 'pattern' | 'result' | 'context'

interface Memory {
  id: string
  content: string           // the actual memory text
  type: MemoryType
  agentId?: string          // which agent created this
  namespace?: string        // grouping (e.g. 'login-feature')
  embedding?: number[]      // vector representation
  timestamp: Date
  expiresAt?: Date
  metadata?: Record<string, unknown>
}

interface MemoryQuery {
  agentId?: string
  namespace?: string
  type?: MemoryType
  timeRange?: { start: Date; end: Date }
  limit?: number
  metadata?: Record<string, unknown>
}

interface MemorySearchResult extends Memory {
  similarity: number  // 0-1, how similar to query
}

interface MemoryBackend {
  initialize(): Promise<void>
  close(): Promise<void>
  store(memory: Memory): Promise<Memory>
  retrieve(id: string): Promise<Memory | undefined>
  update(memory: Memory): Promise<void>
  delete(id: string): Promise<void>
  query(query: MemoryQuery): Promise<Memory[]>
  vectorSearch(embedding: number[], k: number): Promise<MemorySearchResult[]>
  clearAgent(agentId: string): Promise<void>
}
```

## Step 2 — SQLite Backend (sqlite-backend.ts)

```typescript
class SQLiteBackend implements MemoryBackend {
  private db: Database  // better-sqlite3

  async initialize(): Promise<void> {
    // Create tables
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        type TEXT NOT NULL,
        agent_id TEXT,
        namespace TEXT,
        timestamp INTEGER NOT NULL,
        expires_at INTEGER,
        metadata TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_agent ON memories(agent_id);
      CREATE INDEX IF NOT EXISTS idx_namespace ON memories(namespace);
      CREATE INDEX IF NOT EXISTS idx_type ON memories(type);
      CREATE INDEX IF NOT EXISTS idx_timestamp ON memories(timestamp);

      -- Full text search
      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts
      USING fts5(content, content=memories, content_rowid=rowid);
    `)
  }

  async store(memory: Memory): Promise<Memory>
  async retrieve(id: string): Promise<Memory | undefined>
  async query(query: MemoryQuery): Promise<Memory[]>
  async delete(id: string): Promise<void>

  // Full text search
  async textSearch(query: string, limit?: number): Promise<Memory[]>

  getCount(): number
}
```

## Step 3 — LanceDB Backend (lancedb-backend.ts)

```typescript
class LanceDBBackend implements MemoryBackend {
  private db: lancedb.Connection
  private table: lancedb.Table

  async initialize(): Promise<void> {
    this.db = await lancedb.connect('.buddy/memory/vectors')
    // Create table with schema
    // id, content, type, agent_id, namespace, timestamp, vector (embedding)
  }

  async store(memory: Memory): Promise<Memory> {
    // Only store if memory has embedding
    if (!memory.embedding) return memory
    await this.table.add([{
      id: memory.id,
      content: memory.content,
      type: memory.type,
      agent_id: memory.agentId,
      namespace: memory.namespace,
      timestamp: memory.timestamp.getTime(),
      vector: memory.embedding,
    }])
    return memory
  }

  async vectorSearch(embedding: number[], k: number = 10): Promise<MemorySearchResult[]> {
    const results = await this.table
      .search(embedding)
      .limit(k)
      .execute()

    return results.map(r => ({
      ...r,
      similarity: 1 - r._distance,  // LanceDB returns distance, convert to similarity
    }))
  }
}
```

## Step 4 — Hybrid Backend (hybrid-backend.ts)

Combines both backends:

```typescript
class HybridBackend implements MemoryBackend {
  constructor(
    private sqlite: SQLiteBackend,
    private lancedb: LanceDBBackend,
    private embeddingService: EmbeddingService
  )

  async store(memory: Memory): Promise<Memory> {
    // Always store in SQLite
    await this.sqlite.store(memory)

    // Store in LanceDB only if has embedding
    if (memory.embedding?.length > 0) {
      await this.lancedb.store(memory)
    }
    return memory
  }

  async retrieve(id: string): Promise<Memory | undefined> {
    // SQLite is primary for ID lookups
    return this.sqlite.retrieve(id)
  }

  async query(query: MemoryQuery): Promise<Memory[]> {
    // SQLite for structured queries
    return this.sqlite.query(query)
  }

  async vectorSearch(embedding: number[], k: number): Promise<MemorySearchResult[]> {
    // LanceDB for semantic search
    return this.lancedb.vectorSearch(embedding, k)
  }

  // Best of both: SQL filter + vector similarity
  async hybridSearch(
    textQuery: string,
    filter?: MemoryQuery,
    k: number = 10
  ): Promise<MemorySearchResult[]> {
    // 1. Get embedding for query
    const embedding = await this.embeddingService.embed(textQuery)

    // 2. Vector search
    const vectorResults = await this.vectorSearch(embedding, k * 2)

    // 3. Apply SQL filters
    let filtered = vectorResults
    if (filter?.agentId) filtered = filtered.filter(m => m.agentId === filter.agentId)
    if (filter?.namespace) filtered = filtered.filter(m => m.namespace === filter.namespace)
    if (filter?.type) filtered = filtered.filter(m => m.type === filter.type)

    return filtered.slice(0, k)
  }
}
```

## Step 5 — Cache Manager (cache-manager.ts)

In-memory LRU cache to avoid hitting DB for frequent reads:

```typescript
class CacheManager {
  private cache: Map<string, { value: unknown; expiresAt: number }>
  private maxSize: number  // default 1000 entries

  get<T>(key: string): T | undefined
  set(key: string, value: unknown, ttlMs: number): void
  delete(key: string): void
  clear(): void
  size(): number

  // Auto-evict expired entries
  private evict(): void
}
```

## Step 6 — Memory Graph (memory-graph.ts)

Track relationships between memories:

```typescript
class MemoryGraph {
  // Add relationship: memory A relates to memory B
  addEdge(fromId: string, toId: string, relation: string): void

  // Get all memories related to a given memory
  getRelated(memoryId: string, depth?: number): string[]

  // Find path between two memories
  findPath(fromId: string, toId: string): string[]
}
```

## Step 7 — Consolidator (consolidator.ts)

Periodically merge/deduplicate memories:

```typescript
class Consolidator {
  // Find near-duplicate memories and merge them
  async consolidate(namespace?: string): Promise<{ merged: number; deleted: number }>

  // Remove expired memories
  async cleanup(): Promise<{ deleted: number }>

  // Summarize old memories to save space
  async summarize(olderThan: Date): Promise<{ summarized: number }>
}
```

## Wire into MCP Tools

Update `memory-tools.ts`:

```typescript
// memory/store handler
handler: async (input, ctx) => {
  const embedding = await embeddingService.embed(input.content)
  const memory = await hybridBackend.store({
    id: generateId(),
    content: input.content,
    type: input.type || 'fact',
    agentId: input.agentId,
    namespace: input.namespace,
    embedding,
    timestamp: new Date(),
    metadata: input.metadata,
  })
  return memory
}

// memory/search handler
handler: async (input, ctx) => {
  const results = await hybridBackend.hybridSearch(
    input.query,
    { namespace: input.namespace },
    input.topK || 5
  )
  return results
}
```

## Storage Locations

```
.buddy/
├── memory/
│   ├── buddy.db          ← SQLite database
│   └── vectors/          ← LanceDB vector store
│       ├── _latest/
│       └── data/
```

## Testing Phase 6

```typescript
// Store a memory
const memory = await hybridBackend.store({
  id: 'mem-001',
  content: 'The login feature uses JWT tokens with 24h expiry',
  type: 'decision',
  namespace: 'auth',
  embedding: await embeddingService.embed('JWT tokens 24h expiry'),
  timestamp: new Date(),
})

// Retrieve by ID (SQLite)
const retrieved = await hybridBackend.retrieve('mem-001')
assert(retrieved.content === memory.content)

// Semantic search (LanceDB)
const results = await hybridBackend.hybridSearch('how does authentication work?')
assert(results[0].content.includes('JWT'))
assert(results[0].similarity > 0.7)

// SQL filter
const authMemories = await hybridBackend.query({ namespace: 'auth' })
assert(authMemories.length > 0)
```

## Acceptance Criteria

- [ ] SQLite stores and retrieves memories correctly
- [ ] LanceDB stores and searches vectors correctly
- [ ] Hybrid search combines both correctly
- [ ] Cache reduces DB hits for frequent reads
- [ ] memory/store MCP tool uses real HybridBackend
- [ ] memory/search returns semantically relevant results
- [ ] Memories persist across server restarts
- [ ] Consolidator removes duplicates
- [ ] All tests pass

## Next Phase

Once Phase 6 is complete → [Phase 7: Embeddings](phase-07-embeddings.md)

> Note: In practice, build Phase 7 first since Memory depends on Embeddings.
> The phase numbering reflects logical order, not strict build order.
