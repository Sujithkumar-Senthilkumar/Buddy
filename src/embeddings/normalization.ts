/**
 * Buddy Embeddings — Normalization & Similarity
 *
 * Pure math utilities used by the embedding service:
 *
 *   normalize()           — L2-normalize a vector (unit length)
 *   cosineSimilarity()    — dot product of two L2-normalized vectors
 *   dotProduct()          — raw dot product (no normalization assumed)
 *   averageEmbeddings()   — element-wise mean, then re-normalized
 *   euclideanDistance()   — Euclidean distance between two vectors
 */

// ============================================================================
// L2 Normalization
// ============================================================================

/**
 * L2-normalize a vector so its magnitude = 1.
 * After normalization: cosine_similarity(a, b) === dot_product(a, b)
 *
 * Returns the input unchanged if magnitude is 0 (zero vector).
 */
export function normalize(vector: number[]): number[] {
  const magnitude = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
  if (magnitude === 0) return vector.slice();
  return vector.map(v => v / magnitude);
}

// ============================================================================
// Similarity / Distance
// ============================================================================

/**
 * Cosine similarity between two vectors.
 *
 * Both vectors MUST be L2-normalized (unit vectors) for this to equal
 * the true cosine similarity. The embedding model applies normalize: true
 * before returning, so this is safe to call on raw model output.
 *
 * Range: -1 (opposite) to 1 (identical).
 * For semantic similarity: >0.7 = very similar, <0.3 = unrelated.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(
      `Vector dimension mismatch: ${a.length} vs ${b.length}`,
    );
  }
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
  }
  // Clamp to [-1, 1] to guard against floating-point drift
  return Math.max(-1, Math.min(1, dot));
}

/**
 * Raw dot product (no normalization assumed).
 * Use cosineSimilarity() for semantic comparison.
 */
export function dotProduct(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(`Vector dimension mismatch: ${a.length} vs ${b.length}`);
  }
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

/**
 * Euclidean (L2) distance between two vectors.
 * Smaller = more similar.
 */
export function euclideanDistance(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(`Vector dimension mismatch: ${a.length} vs ${b.length}`);
  }
  let sumSq = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sumSq += diff * diff;
  }
  return Math.sqrt(sumSq);
}

// ============================================================================
// Aggregation
// ============================================================================

/**
 * Element-wise mean of multiple embeddings, then L2-normalized.
 *
 * Used for multi-chunk document embedding:
 *   embedDocument = averageEmbeddings(embedChunk1, embedChunk2, ...)
 *
 * Returns empty array if input is empty.
 */
export function averageEmbeddings(embeddings: number[][]): number[] {
  if (embeddings.length === 0) return [];
  if (embeddings.length === 1) return embeddings[0];

  const dims = embeddings[0].length;
  const avg = new Array<number>(dims).fill(0);

  for (const emb of embeddings) {
    if (emb.length !== dims) {
      throw new Error(
        `Embedding dimension mismatch in averageEmbeddings: expected ${dims}, got ${emb.length}`,
      );
    }
    for (let i = 0; i < dims; i++) {
      avg[i] += emb[i];
    }
  }

  for (let i = 0; i < dims; i++) {
    avg[i] /= embeddings.length;
  }

  // Re-normalize the average so it stays on the unit sphere
  return normalize(avg);
}

/**
 * Find the index of the most similar vector to a query vector.
 * Brute-force O(n) — suitable for small in-memory sets.
 * LanceDB handles large-scale ANN search.
 */
export function findMostSimilar(
  query: number[],
  candidates: number[][],
): { index: number; similarity: number } {
  if (candidates.length === 0) return { index: -1, similarity: -1 };

  let bestIdx = 0;
  let bestSim = cosineSimilarity(query, candidates[0]);

  for (let i = 1; i < candidates.length; i++) {
    const sim = cosineSimilarity(query, candidates[i]);
    if (sim > bestSim) {
      bestSim = sim;
      bestIdx = i;
    }
  }

  return { index: bestIdx, similarity: bestSim };
}
