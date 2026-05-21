/**
 * Buddy Embeddings — Transformers Loader
 *
 * Lazy-loads the ONNX embedding model on first use.
 * Singleton pattern: model is loaded once and reused for all subsequent calls.
 *
 * Model: Xenova/all-MiniLM-L6-v2
 *   - 384 dimensions
 *   - ~23MB download (cached by HuggingFace after first run)
 *   - ONNX runtime, runs fully locally in Node.js
 *   - No API key required
 */

// ============================================================================
// Internal types (avoid depending on @huggingface/transformers internal names)
// ============================================================================

type EmbeddingTensor = {
  data: Float32Array;
  dims: number[];
};

type EmbeddingPipeline = (
  text: string,
  options: { pooling: string; normalize: boolean },
) => Promise<EmbeddingTensor>;

const DEFAULT_MODEL = 'Xenova/all-MiniLM-L6-v2';

// ============================================================================
// TransformersLoader
// ============================================================================

export class TransformersLoader {
  private pipe: EmbeddingPipeline | null = null;
  private loadingPromise: Promise<void> | null = null;
  private readonly model: string;

  constructor(model = DEFAULT_MODEL) {
    this.model = model;
  }

  /**
   * Load the model if not already loaded.
   * Safe to call multiple times — subsequent calls are no-ops.
   * Concurrent calls wait on the same promise (no duplicate downloads).
   */
  async load(): Promise<void> {
    if (this.pipe) return;

    // Prevent parallel loads from racing
    if (this.loadingPromise) {
      await this.loadingPromise;
      return;
    }

    this.loadingPromise = (async () => {
      // Dynamic import keeps this tree-shakeable and avoids ESM/CJS issues
      const { pipeline } = await import('@huggingface/transformers');
      this.pipe = (await pipeline(
        'feature-extraction',
        this.model,
      )) as unknown as EmbeddingPipeline;
    })();

    try {
      await this.loadingPromise;
    } finally {
      this.loadingPromise = null;
    }
  }

  /**
   * Embed a single text string → 384-dim float array.
   * mean pooling + L2 normalization applied by the model.
   */
  async embed(text: string): Promise<number[]> {
    await this.load();
    const output = await this.pipe!(text, { pooling: 'mean', normalize: true });
    return Array.from(output.data);
  }

  /**
   * Embed multiple texts sequentially.
   * For true batch efficiency the model handles one at a time here;
   * Phase 8+ can upgrade to true batching if throughput becomes a bottleneck.
   */
  async embedBatch(texts: string[]): Promise<number[][]> {
    await this.load();
    const results: number[][] = [];
    for (const text of texts) {
      const output = await this.pipe!(text, { pooling: 'mean', normalize: true });
      results.push(Array.from(output.data));
    }
    return results;
  }

  isLoaded(): boolean {
    return this.pipe !== null;
  }

  getModel(): string {
    return this.model;
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createTransformersLoader(model?: string): TransformersLoader {
  return new TransformersLoader(model);
}

/** Singleton loader shared across the process (avoid loading model twice) */
let _globalLoader: TransformersLoader | null = null;

export function getGlobalLoader(model?: string): TransformersLoader {
  if (!_globalLoader) {
    _globalLoader = new TransformersLoader(model);
  }
  return _globalLoader;
}
