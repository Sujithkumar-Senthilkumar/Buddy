/**
 * Buddy MCP — WebSocket Transport
 *
 * Standalone WebSocket server for real-time bidirectional communication.
 * Used for agent-to-agent federation (Phase 13).
 */

import { EventEmitter } from 'events';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer, type Server } from 'http';
import type {
  ITransport,
  TransportType,
  MCPRequest,
  MCPResponse,
  MCPNotification,
  RequestHandler,
  NotificationHandler,
  TransportHealthStatus,
  ILogger,
} from '../types.js';

export interface WebSocketTransportConfig {
  host: string;
  port: number;
  path?: string;
  maxConnections?: number;
  heartbeatIntervalMs?: number;
  maxMessageSize?: number;
}

interface ClientConnection {
  id: string;
  ws: WebSocket;
  createdAt: Date;
  lastActivity: Date;
  isAlive: boolean;
}

export class WebSocketTransport extends EventEmitter implements ITransport {
  public readonly type: TransportType = 'websocket';

  private requestHandler?: RequestHandler;
  private notificationHandler?: NotificationHandler;
  private server?: Server;
  private wss?: WebSocketServer;
  private readonly clients = new Map<string, ClientConnection>();
  private heartbeatTimer?: NodeJS.Timeout;
  private running = false;
  private startTime?: number;
  private connCounter = 0;

  private messagesReceived = 0;
  private messagesSent = 0;
  private errors = 0;

  constructor(
    private readonly logger: ILogger,
    private readonly config: WebSocketTransportConfig
  ) {
    super();
  }

  setRequestHandler(handler: RequestHandler): void { this.requestHandler = handler; }
  setNotificationHandler(handler: NotificationHandler): void { this.notificationHandler = handler; }

  async start(): Promise<void> {
    if (this.running) throw new Error('WebSocket transport already running');

    this.server = createServer((_req, res) => {
      res.writeHead(426, { 'Content-Type': 'text/plain' });
      res.end('WebSocket upgrade required');
    });

    this.wss = new WebSocketServer({
      server: this.server,
      path: this.config.path ?? '/ws',
      maxPayload: this.config.maxMessageSize ?? 10 * 1024 * 1024,
    });

    this.wss.on('connection', (ws) => this.handleConnection(ws));

    await new Promise<void>((resolve, reject) => {
      this.server!.listen(this.config.port, this.config.host, resolve);
      this.server!.on('error', reject);
    });

    this.running = true;
    this.startTime = Date.now();
    this.startHeartbeat();
    this.logger.info('WebSocket transport started', { url: `ws://${this.config.host}:${this.config.port}${this.config.path ?? '/ws'}` });
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;

    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);

    for (const [, conn] of this.clients) {
      try { conn.ws.close(1000, 'Server shutting down'); } catch { /* ignore */ }
    }
    this.clients.clear();

    await new Promise<void>((resolve) => { this.wss?.close(() => resolve()); });
    await new Promise<void>((resolve) => { this.server?.close(() => resolve()); });
    this.logger.info('WebSocket transport stopped');
  }

  async send(response: MCPResponse): Promise<void> {
    const msg = JSON.stringify(response);
    for (const [, conn] of this.clients) {
      if (conn.ws.readyState === WebSocket.OPEN) {
        conn.ws.send(msg);
        this.messagesSent++;
      }
    }
  }

  async sendNotification(notification: MCPNotification): Promise<void> {
    const msg = JSON.stringify(notification);
    for (const [, conn] of this.clients) {
      if (conn.ws.readyState === WebSocket.OPEN) {
        conn.ws.send(msg);
        this.messagesSent++;
      }
    }
  }

  getHealthStatus(): TransportHealthStatus {
    return {
      healthy: this.running,
      type: this.type,
      uptime: this.startTime ? Date.now() - this.startTime : 0,
      messagesReceived: this.messagesReceived,
      messagesSent: this.messagesSent,
      errors: this.errors,
    };
  }

  private handleConnection(ws: WebSocket): void {
    const maxConns = this.config.maxConnections ?? 100;
    if (this.clients.size >= maxConns) {
      ws.close(1013, 'Max connections reached');
      return;
    }

    const id = `ws-${++this.connCounter}-${Date.now()}`;
    const conn: ClientConnection = { id, ws, createdAt: new Date(), lastActivity: new Date(), isAlive: true };
    this.clients.set(id, conn);
    this.logger.debug('WS client connected', { id, total: this.clients.size });

    ws.on('pong', () => { conn.isAlive = true; conn.lastActivity = new Date(); });

    ws.on('message', (data) => {
      this.messagesReceived++;
      conn.lastActivity = new Date();
      try {
        const parsed = JSON.parse(data.toString()) as MCPRequest;
        if (parsed.id !== undefined && this.requestHandler) {
          this.requestHandler(parsed)
            .then((resp) => { if (ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(resp)); this.messagesSent++; } })
            .catch((err) => { this.errors++; this.logger.error('WS request error', { error: String(err) }); });
        } else if (parsed.id === undefined && this.notificationHandler) {
          this.notificationHandler(parsed as unknown as import('../types.js').MCPNotification);
        }
      } catch {
        this.errors++;
      }
    });

    ws.on('close', () => {
      this.clients.delete(id);
      this.logger.debug('WS client disconnected', { id, remaining: this.clients.size });
    });

    ws.on('error', (err) => {
      this.errors++;
      this.clients.delete(id);
      this.logger.error('WS client error', { id, error: err.message });
    });
  }

  private startHeartbeat(): void {
    const interval = this.config.heartbeatIntervalMs ?? 30000;
    this.heartbeatTimer = setInterval(() => {
      for (const [id, conn] of this.clients) {
        if (!conn.isAlive) {
          conn.ws.terminate();
          this.clients.delete(id);
          continue;
        }
        conn.isAlive = false;
        conn.ws.ping();
      }
    }, interval);
  }
}
