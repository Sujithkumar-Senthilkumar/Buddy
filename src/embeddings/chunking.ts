/**
 * Buddy Embeddings — Text Chunker
 *
 * Splits long text into chunks before embedding so no single
 * chunk exceeds the model's context window (~512 tokens).
 *
 * Three strategies:
 *   fixed     — character-window chunks (1 token ≈ 4 chars), with overlap
 *   sentence  — split on sentence boundaries, group until maxTokens reached
 *   paragraph — split on blank lines (\n\n), optionally merge small ones
 *
 * All strategies include configurable overlap so adjacent chunks share
 * context at their boundaries.
 */

import type { ChunkOptions, ChunkStrategy } from './types.js';

// ============================================================================
// Defaults
// ============================================================================

const DEFAULT_OPTIONS: ChunkOptions = {
  maxTokens: 512,
  overlap: 50,
  strategy: 'fixed',
};

/** Rough token estimate: 1 token ≈ 4 characters */
const CHARS_PER_TOKEN = 4;

// ============================================================================
// TextChunker
// ============================================================================

export class TextChunker {
  private readonly defaultOptions: ChunkOptions;

  constructor(defaultOptions: Partial<ChunkOptions> = {}) {
    this.defaultOptions = { ...DEFAULT_OPTIONS, ...defaultOptions };
  }

  /**
   * Split text into chunks.
   * Returns single-element array if text fits in one chunk.
   */
  chunk(text: string, options?: Partial<ChunkOptions>): string[] {
    const opts: ChunkOptions = { ...this.defaultOptions, ...options };
    const trimmed = text.trim();
    if (!trimmed) return [];

    const maxChars = opts.maxTokens * CHARS_PER_TOKEN;

    // Short text fits in one chunk — no splitting needed
    if (trimmed.length <= maxChars) return [trimmed];

    switch (opts.strategy) {
      case 'sentence':
        return this.chunkBySentence(trimmed, opts);
      case 'paragraph':
        return this.chunkByParagraph(trimmed, opts);
      case 'fixed':
      default:
        return this.chunkFixed(trimmed, opts);
    }
  }

  // ============================================================================
  // Fixed strategy
  // ============================================================================

  /**
   * Slide a character window across the text.
   * Step = (maxTokens - overlap) * CHARS_PER_TOKEN
   */
  private chunkFixed(text: string, opts: ChunkOptions): string[] {
    const maxChars = opts.maxTokens * CHARS_PER_TOKEN;
    const overlapChars = opts.overlap * CHARS_PER_TOKEN;
    const step = maxChars - overlapChars;

    if (step <= 0) {
      // Bad config: overlap >= maxTokens → just return full text
      return [text];
    }

    const chunks: string[] = [];
    let start = 0;

    while (start < text.length) {
      const end = Math.min(start + maxChars, text.length);
      chunks.push(text.slice(start, end).trim());
      if (end >= text.length) break;
      start += step;
    }

    return chunks.filter(c => c.length > 0);
  }

  // ============================================================================
  // Sentence strategy
  // ============================================================================

  /**
   * Split on sentence boundaries (`. `, `! `, `? `, `.\n`, etc.)
   * then group sentences until maxTokens is reached.
   */
  private chunkBySentence(text: string, opts: ChunkOptions): string[] {
    const sentences = this.splitSentences(text);
    const maxChars = opts.maxTokens * CHARS_PER_TOKEN;
    const overlapChars = opts.overlap * CHARS_PER_TOKEN;

    const chunks: string[] = [];
    let current = '';
    let overlapBuffer = '';

    for (const sentence of sentences) {
      const candidate = current ? `${current} ${sentence}` : sentence;

      if (candidate.length <= maxChars) {
        current = candidate;
      } else {
        // Flush current chunk
        if (current) {
          chunks.push(current.trim());
          // Build overlap from end of current chunk
          overlapBuffer = current.slice(Math.max(0, current.length - overlapChars));
        }
        // Start new chunk with overlap + this sentence
        current = overlapBuffer ? `${overlapBuffer} ${sentence}` : sentence;

        // If a single sentence is still too long, fall back to fixed chunking
        if (current.length > maxChars) {
          const subChunks = this.chunkFixed(current, opts);
          chunks.push(...subChunks.slice(0, -1));
          current = subChunks[subChunks.length - 1] ?? '';
        }
      }
    }

    if (current.trim()) chunks.push(current.trim());
    return chunks.filter(c => c.length > 0);
  }

  private splitSentences(text: string): string[] {
    // Split on `. `, `! `, `? `, or `.\n` — keep delimiter with preceding text
    return text
      .split(/(?<=[.!?])\s+/)
      .map(s => s.trim())
      .filter(s => s.length > 0);
  }

  // ============================================================================
  // Paragraph strategy
  // ============================================================================

  /**
   * Split on blank lines (\n\n or more).
   * Merge consecutive short paragraphs until maxTokens is reached.
   */
  private chunkByParagraph(text: string, opts: ChunkOptions): string[] {
    const paragraphs = text
      .split(/\n{2,}/)
      .map(p => p.trim())
      .filter(p => p.length > 0);

    const maxChars = opts.maxTokens * CHARS_PER_TOKEN;
    const overlapChars = opts.overlap * CHARS_PER_TOKEN;

    const chunks: string[] = [];
    let current = '';

    for (const para of paragraphs) {
      const separator = current ? '\n\n' : '';
      const candidate = `${current}${separator}${para}`;

      if (candidate.length <= maxChars) {
        current = candidate;
      } else {
        // Flush
        if (current) {
          chunks.push(current.trim());
          const overlap = current.slice(Math.max(0, current.length - overlapChars));
          current = `${overlap}\n\n${para}`;
        } else {
          // Single paragraph larger than maxChars — fall back to fixed
          const subChunks = this.chunkFixed(para, opts);
          chunks.push(...subChunks.slice(0, -1));
          current = subChunks[subChunks.length - 1] ?? '';
        }
      }
    }

    if (current.trim()) chunks.push(current.trim());
    return chunks.filter(c => c.length > 0);
  }

  // ============================================================================
  // Utility
  // ============================================================================

  /** Estimate token count for a string (rough: 1 token ≈ 4 chars) */
  estimateTokens(text: string): number {
    return Math.ceil(text.length / CHARS_PER_TOKEN);
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createTextChunker(defaults?: Partial<ChunkOptions>): TextChunker {
  return new TextChunker(defaults);
}
