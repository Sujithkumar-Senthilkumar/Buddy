# Phase 7 — Embeddings

## Goal
Build the embedding service that converts text to vectors. This feeds into the memory system's semantic search.

## What You're Building

```
src/embeddings/
├── embedding-service.ts
├── transformers-loader.ts
├── chunking.ts
├── normalization.ts
├── persistent-cache.ts
└── types.ts
```

## Build This BEFORE Phase 6

Even though it's numbered Phase 7, build this before Phase 6 because Memory depends on it.

## How Embeddings Work

```
Text: "The login feature uses JWT tokens"
    │
    ▼
Embedding Model (all-MiniLM-L6-v2)
    │
    ▼
Vector: [0.12, -0.34, 0.89, 0.02, ...] (384 dimensions)
    │
    ▼
Stored in LanceDB alongside the text
    │
    ▼
Later: search "how does auth work?"
    │
    ▼
Query also converted to vector: [0.11, -0.31, 0.91, ...]
    │
    ▼
LanceDB finds vectors closest to query vector
    │
    ▼
Returns: "The login feature uses JWT tokens" (similarity: 0.94)
```

## Dependencies

```bash
pnpm add @xenova/transformers
```

> @xenova/transformers runs embedding models locally in Node.js.
> No API key needed. Model downloads once (~25MB) and is cached.

## Step 1 — Types (types.ts)

```typescript
interface EmbeddingResult {
  text: string
  embedding: number[]
  dimensions: number
  model: string
  computedAt: Date
}

interface EmbeddingServiceConfig {
  model: string           // default: 'Xenova/all-MiniLM-L6-v2'
  dimensions: number      // default: 384
  cacheEnabled: boolean   // default: true
  cachePath: string       // default: '.buddy/cache/embeddings'
  batchSize: number       // default: 32
}
```

## Step 2 — Transformers Loader (transformers-loader.ts)

Lazy-loads the model on first use:

```typescript
class TransformersLoader {
  private pipeline: unknown = null
  private loading: Promise<void> | null = null

  async load(model: string): Promise<void> {
    if (this.pipeline) return
    if (this.loading) return this.loading

    this.loading = (async () => {
      const { pipeline } = await import('@xenova/transformers')
      this.pipeline = await pipeline('feature-extraction', model)
    })()

    await this.loading
  }

  async embed(text: string): Promise<number[]> {
    await this.load('Xenova/all-MiniLM-L6-v2')
    const output = await this.pipeline(text, {
      pooling: 'mean',
      normalize: true,
    })
    return Array.from(output.data)
  }
}
```

## Step 3 — Persistent Cache (persistent-cache.ts)

Avoid re-computing embeddings for the same text:

```typescript
class PersistentCache {
  private memCache: Map<string, number[]>  // in-memory LRU
  private cachePath: string

  // Hash text → use as cache key
  private hash(text: string): string {
    return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)
  }

  async get(text: string): Promise<number[] | undefined>
  async set(text: string, embedding: number[]): Promise<void>
  async has(text: string): Promise<boolean>
  async clear(): Promise<void>
  getStats(): { hits: number; misses: number; size: number }
}
```

Cache storage: `.buddy/cache/embeddings/<hash>.json`

## Step 4 — Chunking (chunking.ts)

Split long text into chunks before embedding:

```typescript
class TextChunker {
  // Split text into overlapping chunks
  chunk(text: string, options?: ChunkOptions): string[]
}

interface ChunkOptions {
  maxTokens: number    // default: 512
  overlap: number      // default: 50 tokens overlap between chunks
  strategy: 'sentence' | 'paragraph' | 'fixed'
}

// Example:
// Input: 500-word document
// Output: ['chunk 1 (200 words)', 'chunk 2 (200 words, 50 overlap)', ...]
```

## Step 5 — Normalization (normalization.ts)

```typescript
// L2 normalize a vector (makes cosine similarity = dot product)
function normalize(vector: number[]): number[]

// Compute cosine similarity between two vectors
function cosineSimilarity(a: number[], b: number[]): number

// Average multiple embeddings (for multi-chunk documents)
function averageEmbeddings(embeddings: number[][]): number[]
```

## Step 6 — Embedding Service (embedding-service.ts)

Main entry point:

```typescript
class EmbeddingService {
  constructor(
    private loader: TransformersLoader,
    private cache: PersistentCache,
    private chunker: TextChunker,
    private config: EmbeddingServiceConfig
  )

  // Embed a single text
  async embed(text: string): Promise<number[]>

  // Embed multiple texts in batch (more efficient)
  async embedBatch(texts: string[]): Promise<number[][]>

  // Embed long document (auto-chunks + averages)
  async embedDocument(text: string): Promise<number[]>

  // Compute similarity between two texts
  async similarity(text1: string, text2: string): Promise<number>

  getStats(): EmbeddingStats
}
```

## Usage in Memory System

```typescript
// In HybridBackend.store():
const embedding = await embeddingService.embed(memory.content)
memory.embedding = embedding
await lancedb.store(memory)  // now has vector

// In HybridBackend.hybridSearch():
const queryEmbedding = await embeddingService.embed(query)
const results = await lancedb.vectorSearch(queryEmbedding, k)
```

## Testing Phase 7

```typescript
// Basic embedding
const embedding = await embeddingService.embed('hello world')
assert(embedding.length === 384)
assert(embedding.every(v => typeof v === 'number'))

// Cache hit
const e1 = await embeddingService.embed('test text')
const e2 = await embeddingService.embed('test text')  // from cache
assert(JSON.stringify(e1) === JSON.stringify(e2))
assert(embeddingService.getStats().cacheHits > 0)

// Similarity
const sim = await embeddingService.similarity(
  'JWT authentication token',
  'login with JSON web token'
)
assert(sim > 0.7)  // semantically similar

// Different texts
const sim2 = await embeddingService.similarity(
  'JWT authentication',
  'database migration script'
)
assert(sim2 < 0.3)  // semantically different

// Chunking long text
const chunks = chunker.chunk('a'.repeat(10000), { maxTokens: 512 })
assert(chunks.length > 1)
```

## Acceptance Criteria

- [ ] Model downloads and loads on first use
- [ ] Embeddings are 384-dimensional float arrays
- [ ] Cache prevents re-computing same text
- [ ] Similar texts have similarity > 0.7
- [ ] Different texts have similarity < 0.3
- [ ] Long documents are chunked and averaged
- [ ] Batch embedding is faster than individual calls
- [ ] All tests pass

## Next Phase

Once Phase 7 is complete → go back to [Phase 6: Memory](phase-06-memory.md) and wire in the embedding service.
