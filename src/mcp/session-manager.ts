/**
 * Buddy MCP — Session Manager
 *
 * Manages MCP client sessions with lifecycle, timeout cleanup,
 * and per-session metrics.
 */

import { EventEmitter } from 'events';
import { randomBytes } from 'crypto';
import type {
  MCPSession,
  SessionState,
  TransportType,
  MCPClientInfo,
  MCPCapabilities,
  ILogger,
} from './types.js';

export interface SessionConfig {
  maxSessions?: number;
  sessionTimeoutMs?: number;
  cleanupIntervalMs?: number;
}

const DEFAULTS: Required<SessionConfig> = {
  maxSessions: 100,
  sessionTimeoutMs: 30 * 60 * 1000, // 30 min
  cleanupIntervalMs: 60 * 1000,      // 1 min
};

export class SessionManager extends EventEmitter {
  private readonly sessions = new Map<string, MCPSession>();
  private readonly config: Required<SessionConfig>;
  private cleanupTimer?: NodeJS.Timeout;

  private totalCreated = 0;
  private totalClosed = 0;
  private totalExpired = 0;

  constructor(private readonly logger: ILogger, config: SessionConfig = {}) {
    super();
    this.config = { ...DEFAULTS, ...config };
    this.startCleanup();
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  createSession(transport: TransportType): MCPSession {
    if (this.sessions.size >= this.config.maxSessions) {
      throw new Error(`Max sessions (${this.config.maxSessions}) reached`);
    }

    const id = `sess-${randomBytes(8).toString('hex')}`;
    const session: MCPSession = {
      id,
      transport,
      state: 'connecting',
      createdAt: new Date(),
      lastActivityAt: new Date(),
      isInitialized: false,
      metrics: { requestCount: 0, errorCount: 0, avgResponseTime: 0, lastResponseTime: 0 },
    };

    this.sessions.set(id, session);
    this.totalCreated++;
    this.logger.debug('Session created', { id, transport });
    this.emit('session:created', session);
    return session;
  }

  initializeSession(
    sessionId: string,
    clientInfo?: MCPClientInfo,
    capabilities?: MCPCapabilities
  ): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;

    session.isInitialized = true;
    session.state = 'active';
    session.clientInfo = clientInfo;
    session.capabilities = capabilities;
    session.lastActivityAt = new Date();

    this.logger.info('Session initialized', { id: sessionId, client: clientInfo?.name });
    this.emit('session:initialized', session);
    return true;
  }

  closeSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;

    session.state = 'closed';
    this.sessions.delete(sessionId);
    this.totalClosed++;

    this.logger.debug('Session closed', { id: sessionId });
    this.emit('session:closed', { id: sessionId });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Lookup & Update
  // ---------------------------------------------------------------------------

  getSession(sessionId: string): MCPSession | undefined {
    return this.sessions.get(sessionId);
  }

  getSessions(): MCPSession[] {
    return [...this.sessions.values()];
  }

  touchSession(sessionId: string, responseTimeMs?: number): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    session.lastActivityAt = new Date();
    session.metrics.requestCount++;

    if (responseTimeMs !== undefined) {
      const n = session.metrics.requestCount;
      session.metrics.lastResponseTime = responseTimeMs;
      session.metrics.avgResponseTime =
        (session.metrics.avgResponseTime * (n - 1) + responseTimeMs) / n;
    }
  }

  recordSessionError(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) session.metrics.errorCount++;
  }

  // ---------------------------------------------------------------------------
  // Stats
  // ---------------------------------------------------------------------------

  getStats(): Record<string, unknown> {
    return {
      active: this.sessions.size,
      totalCreated: this.totalCreated,
      totalClosed: this.totalClosed,
      totalExpired: this.totalExpired,
      maxSessions: this.config.maxSessions,
    };
  }

  shutdown(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    for (const id of this.sessions.keys()) this.closeSession(id);
  }

  // ---------------------------------------------------------------------------
  // Cleanup
  // ---------------------------------------------------------------------------

  private startCleanup(): void {
    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [id, session] of this.sessions) {
        const idle = now - session.lastActivityAt.getTime();
        if (idle > this.config.sessionTimeoutMs) {
          this.sessions.delete(id);
          this.totalExpired++;
          this.logger.debug('Session expired', { id, idleMs: idle });
          this.emit('session:expired', { id });
        }
      }
    }, this.config.cleanupIntervalMs);

    this.cleanupTimer.unref(); // don't keep process alive just for cleanup
  }
}

export function createSessionManager(logger: ILogger, config?: SessionConfig): SessionManager {
  return new SessionManager(logger, config);
}
