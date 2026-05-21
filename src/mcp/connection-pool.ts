/**
 * Buddy MCP — Connection Pool
 *
 * Manages a pool of reusable MCP connections with idle timeout
 * eviction, acquire queue, and health monitoring.
 */

import { EventEmitter } from 'events';
import { randomBytes } from 'crypto';
import type {
  PooledConnection,
  ConnectionPoolStats,
  ConnectionPoolConfig,
  ConnectionState,
  IConnectionPool,
  TransportType,
  ILogger,
} from './types.js';

const DEFAULTS: ConnectionPoolConfig = {
  maxConnections: 10,
  minConnections: 2,
  idleTimeout: 30_000,
  acquireTimeout: 5_000,
  maxWaitingClients: 50,
  evictionRunInterval: 10_000,
};

// ---------------------------------------------------------------------------
// Managed Connection
// ---------------------------------------------------------------------------

class ManagedConnection implements PooledConnection {
  public state: ConnectionState = 'idle';
  public lastUsedAt: Date;
  public useCount = 0;

  constructor(
    public readonly id: string,
    public readonly transport: TransportType,
    public readonly createdAt: Date = new Date(),
    public metadata?: Record<string, unknown>
  ) {
    this.lastUsedAt = this.createdAt;
  }

  acquire(): void {
    this.state = 'busy';
    this.lastUsedAt = new Date();
    this.useCount++;
  }

  release(): void {
    this.state = 'idle';
    this.lastUsedAt = new Date();
  }

  isExpired(idleTimeoutMs: number): boolean {
    if (this.state !== 'idle') return false;
    return Date.now() - this.lastUsedAt.getTime() > idleTimeoutMs;
  }
}

// ---------------------------------------------------------------------------
// Waiter
// ---------------------------------------------------------------------------

interface Waiter {
  transport: TransportType;
  resolve: (conn: PooledConnection) => void;
  reject: (err: Error) => void;
  timeoutHandle: NodeJS.Timeout;
}

// ---------------------------------------------------------------------------
// Connection Pool
// ---------------------------------------------------------------------------

export class ConnectionPool extends EventEmitter implements IConnectionPool {
  private readonly connections = new Map<string, ManagedConnection>();
  private readonly waiters: Waiter[] = [];
  private readonly config: ConnectionPoolConfig;
  private evictionTimer?: NodeJS.Timeout;

  private created = 0;
  private destroyed = 0;

  constructor(private readonly logger: ILogger, config: Partial<ConnectionPoolConfig> = {}) {
    super();
    this.config = { ...DEFAULTS, ...config };
    this.startEviction();
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  async acquire(transport: TransportType): Promise<PooledConnection> {
    // Find an idle connection for this transport
    for (const conn of this.connections.values()) {
      if (conn.state === 'idle' && conn.transport === transport) {
        conn.acquire();
        this.logger.debug('Connection acquired from pool', { id: conn.id });
        return conn;
      }
    }

    // Create a new one if under limit
    if (this.connections.size < this.config.maxConnections) {
      const conn = this.createConnection(transport);
      conn.acquire();
      return conn;
    }

    // Queue the waiter
    if (this.waiters.length >= this.config.maxWaitingClients) {
      throw new Error('Connection pool: max waiting clients exceeded');
    }

    return new Promise<PooledConnection>((resolve, reject) => {
      const timeoutHandle = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timeoutHandle === timeoutHandle);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new Error('Connection pool: acquire timeout'));
      }, this.config.acquireTimeout);

      this.waiters.push({ transport, resolve, reject, timeoutHandle });
      this.logger.debug('Waiting for connection', { transport, queueLength: this.waiters.length });
    });
  }

  release(connectionId: string): void {
    const conn = this.connections.get(connectionId);
    if (!conn) return;

    conn.release();
    this.logger.debug('Connection released', { id: connectionId });

    // Serve a waiting client if any
    const waiterIdx = this.waiters.findIndex((w) => w.transport === conn.transport);
    if (waiterIdx !== -1) {
      const [waiter] = this.waiters.splice(waiterIdx, 1);
      clearTimeout(waiter.timeoutHandle);
      conn.acquire();
      waiter.resolve(conn);
    }
  }

  destroy(connectionId: string): void {
    const conn = this.connections.get(connectionId);
    if (!conn) return;
    conn.state = 'closed';
    this.connections.delete(connectionId);
    this.destroyed++;
    this.emit('connection:destroyed', { id: connectionId });
    this.logger.debug('Connection destroyed', { id: connectionId });
  }

  getStats(): ConnectionPoolStats {
    let idle = 0, busy = 0;
    for (const conn of this.connections.values()) {
      if (conn.state === 'idle') idle++;
      else if (conn.state === 'busy') busy++;
    }
    return {
      total: this.connections.size,
      idle,
      busy,
      waiting: this.waiters.length,
      created: this.created,
      destroyed: this.destroyed,
    };
  }

  async shutdown(): Promise<void> {
    if (this.evictionTimer) clearInterval(this.evictionTimer);

    for (const waiter of this.waiters) {
      clearTimeout(waiter.timeoutHandle);
      waiter.reject(new Error('Connection pool shut down'));
    }
    this.waiters.length = 0;

    for (const id of this.connections.keys()) this.destroy(id);
    this.logger.info('Connection pool shut down', { created: this.created, destroyed: this.destroyed });
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private createConnection(transport: TransportType): ManagedConnection {
    const id = `conn-${randomBytes(6).toString('hex')}`;
    const conn = new ManagedConnection(id, transport);
    this.connections.set(id, conn);
    this.created++;
    this.emit('connection:created', { id, transport });
    return conn;
  }

  private startEviction(): void {
    this.evictionTimer = setInterval(() => {
      for (const conn of this.connections.values()) {
        if (conn.isExpired(this.config.idleTimeout) &&
            this.connections.size > this.config.minConnections) {
          this.destroy(conn.id);
        }
      }
    }, this.config.evictionRunInterval);

    this.evictionTimer.unref();
  }
}

export function createConnectionPool(logger: ILogger, config?: Partial<ConnectionPoolConfig>): ConnectionPool {
  return new ConnectionPool(logger, config);
}
