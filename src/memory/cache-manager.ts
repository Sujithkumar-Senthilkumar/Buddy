/**
 * Buddy Memory — Cache Manager
 *
 * In-memory LRU cache with TTL for hot reads.
 * Prevents repeated DB hits for the same memory IDs.
 *
 * Used by HybridBackend for retrieve() calls.
 * Also available for any other component needing a keyed TTL store.
 *
 * Eviction:
 *   - TTL: entries expire after ttlMs
 *   - Size: FIFO eviction when maxSize is reached
 *   - Explicit: delete(key) / clear()
 */

// ============================================================================
// CacheManager
// ============================================================================

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class CacheManager<T = unknown> {
  private readonly cache = new Map<string, CacheEntry<T>>();
  private readonly insertionOrder: string[] = [];
  private readonly maxSize: number;
  private readonly defaultTtlMs: number;

  constructor(maxSize = 1000, defaultTtlMs = 60_000) {
    this.maxSize = maxSize;
    this.defaultTtlMs = defaultTtlMs;
  }

  // ============================================================================
  // Public API
  // ============================================================================

  get(key: string): T | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;

    if (entry.expiresAt <= Date.now()) {
      // Expired — evict on read
      this.cache.delete(key);
      const idx = this.insertionOrder.indexOf(key);
      if (idx !== -1) this.insertionOrder.splice(idx, 1);
      return undefined;
    }

    return entry.value;
  }

  set(key: string, value: T, ttlMs?: number): void {
    // Evict oldest if at capacity
    if (!this.cache.has(key) && this.cache.size >= this.maxSize) {
      const oldest = this.insertionOrder.shift();
      if (oldest) this.cache.delete(oldest);
    }

    // Track insertion order (for new keys)
    if (!this.cache.has(key)) {
      this.insertionOrder.push(key);
    }

    this.cache.set(key, {
      value,
      expiresAt: Date.now() + (ttlMs ?? this.defaultTtlMs),
    });
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  delete(key: string): void {
    this.cache.delete(key);
    const idx = this.insertionOrder.indexOf(key);
    if (idx !== -1) this.insertionOrder.splice(idx, 1);
  }

  clear(): void {
    this.cache.clear();
    this.insertionOrder.length = 0;
  }

  size(): number {
    return this.cache.size;
  }

  /** Sweep and remove all expired entries */
  evict(): number {
    const now = Date.now();
    let evicted = 0;
    for (const [key, entry] of this.cache) {
      if (entry.expiresAt <= now) {
        this.cache.delete(key);
        const idx = this.insertionOrder.indexOf(key);
        if (idx !== -1) this.insertionOrder.splice(idx, 1);
        evicted++;
      }
    }
    return evicted;
  }

  getStats(): { size: number; maxSize: number; defaultTtlMs: number } {
    return { size: this.cache.size, maxSize: this.maxSize, defaultTtlMs: this.defaultTtlMs };
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createCacheManager<T = unknown>(
  maxSize = 1000,
  defaultTtlMs = 60_000,
): CacheManager<T> {
  return new CacheManager<T>(maxSize, defaultTtlMs);
}
