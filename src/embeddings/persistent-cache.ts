/**
 * Buddy Embeddings — Persistent Cache
 *
 * Two-layer cache for computed embeddings:
 *
 *   Layer 1 — In-memory Map (fast, bounded by maxMemSize)
 *   Layer 2 — Disk JSON files at cachePath/<sha256-16>.json (survives restarts)
 *
 * Cache key = first 16 hex chars of SHA-256(text).
 * Disk format: { embedding: number[] }
 *
 * Eviction: FIFO — oldest in-memory entries dropped when maxMemSize reached.
 * Disk entries are never auto-deleted (they are cheap and reusable).
 */

import { getBuddyDir } from '../utils/workspace-root.js';

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CacheStats } from './types.js';

// ============================================================================
// PersistentCache
// ============================================================================

export class PersistentCache {
  private readonly memCache = new Map<string, number[]>();
  private readonly insertionOrder: string[] = [];
  private readonly maxMemSize: number;
  private readonly cachePath: string;

  private hits = 0;
  private misses = 0;

  constructor(cachePath?: string, maxMemSize = 1000) {
    this.cachePath = cachePath ?? getBuddyDir('cache/embeddings');
    this.maxMemSize = maxMemSize;
    this.ensureCacheDir();
  }

  // ============================================================================
  // Public API
  // ============================================================================

  async get(text: string): Promise<number[] | undefined> {
    const key = this.hash(text);

    // Layer 1: memory
    const mem = this.memCache.get(key);
    if (mem) {
      this.hits++;
      return mem;
    }

    // Layer 2: disk
    const diskPath = this.diskPath(key);
    if (existsSync(diskPath)) {
      try {
        const raw = readFileSync(diskPath, 'utf8');
        const parsed = JSON.parse(raw) as { embedding: number[] };
        if (Array.isArray(parsed.embedding)) {
          // Warm the memory cache on disk hit
          this.setMem(key, parsed.embedding);
          this.hits++;
          return parsed.embedding;
        }
      } catch {
        // Corrupted file — fall through to miss
      }
    }

    this.misses++;
    return undefined;
  }

  async set(text: string, embedding: number[]): Promise<void> {
    const key = this.hash(text);

    // Layer 1: memory
    this.setMem(key, embedding);

    // Layer 2: disk
    try {
      writeFileSync(this.diskPath(key), JSON.stringify({ embedding }), 'utf8');
    } catch {
      // Non-fatal — memory cache still works if disk write fails
    }
  }

  async has(text: string): Promise<boolean> {
    const key = this.hash(text);
    if (this.memCache.has(key)) return true;
    return existsSync(this.diskPath(key));
  }

  /** Clear in-memory cache only (disk files are preserved). */
  clearMem(): void {
    this.memCache.clear();
    this.insertionOrder.length = 0;
  }

  /** Clear both memory and disk cache. */
  clearAll(): void {
    this.clearMem();
    try {
      const files = readdirSync(this.cachePath);
      for (const f of files) {
        if (f.endsWith('.json')) {
          try {
            const { unlinkSync } = require('node:fs') as typeof import('node:fs');
            unlinkSync(join(this.cachePath, f));
          } catch {
            // ignore individual delete errors
          }
        }
      }
    } catch {
      // ignore if directory doesn't exist
    }
    this.hits = 0;
    this.misses = 0;
  }

  getStats(): CacheStats {
    let diskEntries = 0;
    try {
      diskEntries = readdirSync(this.cachePath).filter(f => f.endsWith('.json')).length;
    } catch {
      diskEntries = 0;
    }
    return {
      hits: this.hits,
      misses: this.misses,
      memSize: this.memCache.size,
      diskEntries,
    };
  }

  // ============================================================================
  // Private helpers
  // ============================================================================

  private hash(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
  }

  private diskPath(key: string): string {
    return join(this.cachePath, `${key}.json`);
  }

  private ensureCacheDir(): void {
    if (!existsSync(this.cachePath)) {
      mkdirSync(this.cachePath, { recursive: true });
    }
  }

  /**
   * Store in the in-memory Map.
   * Evicts the oldest entry (FIFO) when maxMemSize is reached.
   */
  private setMem(key: string, embedding: number[]): void {
    if (!this.memCache.has(key)) {
      if (this.memCache.size >= this.maxMemSize) {
        const oldest = this.insertionOrder.shift();
        if (oldest) this.memCache.delete(oldest);
      }
      this.insertionOrder.push(key);
    }
    this.memCache.set(key, embedding);
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createPersistentCache(
  cachePath = '.buddy/cache/embeddings',
  maxMemSize = 1000,
): PersistentCache {
  return new PersistentCache(cachePath, maxMemSize);
}
