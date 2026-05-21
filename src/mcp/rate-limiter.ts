/**
 * Buddy MCP — Rate Limiter
 *
 * Per-session sliding-window rate limiter.
 * Returns true if the request is allowed, false if limit exceeded.
 */

export interface RateLimiterConfig {
  /** Max requests allowed per window */
  maxRequests: number;
  /** Window duration in milliseconds */
  windowMs: number;
}

const DEFAULTS: RateLimiterConfig = {
  maxRequests: 100,
  windowMs: 60_000, // 1 minute
};

interface WindowEntry {
  timestamps: number[];
}

export class RateLimiter {
  private readonly windows = new Map<string, WindowEntry>();
  private readonly config: RateLimiterConfig;
  private cleanupTimer?: NodeJS.Timeout;

  constructor(config: Partial<RateLimiterConfig> = {}) {
    this.config = { ...DEFAULTS, ...config };
    this.startCleanup();
  }

  /**
   * Check if a request from sessionId is allowed.
   * Returns true (allowed) or false (rate limited → 429).
   */
  check(sessionId: string): boolean {
    const now = Date.now();
    const cutoff = now - this.config.windowMs;

    if (!this.windows.has(sessionId)) {
      this.windows.set(sessionId, { timestamps: [] });
    }

    const entry = this.windows.get(sessionId)!;

    // Evict timestamps outside the current window
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);

    if (entry.timestamps.length >= this.config.maxRequests) {
      return false; // rate limited
    }

    entry.timestamps.push(now);
    return true;
  }

  /** How many requests remain in the current window for a session */
  remaining(sessionId: string): number {
    const now = Date.now();
    const cutoff = now - this.config.windowMs;
    const entry = this.windows.get(sessionId);
    if (!entry) return this.config.maxRequests;
    const active = entry.timestamps.filter((t) => t > cutoff).length;
    return Math.max(0, this.config.maxRequests - active);
  }

  /** Reset the window for a session (e.g. on session close) */
  reset(sessionId: string): void {
    this.windows.delete(sessionId);
  }

  shutdown(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.windows.clear();
  }

  private startCleanup(): void {
    // Purge stale session windows every 5 minutes
    this.cleanupTimer = setInterval(() => {
      const cutoff = Date.now() - this.config.windowMs;
      for (const [id, entry] of this.windows) {
        if (entry.timestamps.every((t) => t <= cutoff)) {
          this.windows.delete(id);
        }
      }
    }, 5 * 60_000);
    this.cleanupTimer.unref();
  }
}

export function createRateLimiter(config?: Partial<RateLimiterConfig>): RateLimiter {
  return new RateLimiter(config);
}
