/**
 * Buddy MCP — HTTP Transport
 *
 * Express-based HTTP transport with embedded WebSocket support.
 * Used for remote/network access and testing via curl/Postman.
 */

import { EventEmitter } from 'events';
import express, { type Express, type Request, type Response } from 'express';
import { createServer, type Server } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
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

export interface HttpTransportConfig {
  host: string;
  port: number;
  corsEnabled?: boolean;
  corsOrigins?: string[];
  maxRequestSize?: string;
}

export class HttpTransport extends EventEmitter implements ITransport {
  public readonly type: TransportType = 'http';

  private requestHandler?: RequestHandler;
  private notificationHandler?: NotificationHandler;
  private readonly app: Express;
  private server?: Server;
  private wss?: WebSocketServer;
  private running = false;
  private startTime?: number;
  private readonly activeWsClients = new Set<WebSocket>();

  private messagesReceived = 0;
  private messagesSent = 0;
  private errors = 0;

  constructor(
    private readonly logger: ILogger,
    private readonly config: HttpTransportConfig
  ) {
    super();
    this.app = express();
    this.setupMiddleware();
    this.setupRoutes();
  }

  setRequestHandler(handler: RequestHandler): void { this.requestHandler = handler; }
  setNotificationHandler(handler: NotificationHandler): void { this.notificationHandler = handler; }

  private setupMiddleware(): void {
    this.app.use(express.json({ limit: this.config.maxRequestSize || '10mb' }));

    // CORS
    if (this.config.corsEnabled !== false) {
      const origins = this.config.corsOrigins ?? ['*'];
      this.app.use((_req, res, next) => {
        const origin = origins.includes('*') ? '*' : origins.join(',');
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        if (_req.method === 'OPTIONS') { res.sendStatus(204); return; }
        next();
      });
    }

    // Security headers
    this.app.use((_req, res, next) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('X-XSS-Protection', '1; mode=block');
      next();
    });
  }

  private setupRoutes(): void {
    // Health check
    this.app.get('/health', (_req, res) => {
      res.json({ status: 'ok', transport: 'http', uptime: this.startTime ? Date.now() - this.startTime : 0 });
    });

    // JSON-RPC endpoint
    this.app.post('/rpc', async (req: Request, res: Response) => {
      this.messagesReceived++;
      if (!this.requestHandler) {
        res.status(503).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'No handler registered' } });
        return;
      }
      try {
        const response = await this.requestHandler(req.body as MCPRequest);
        this.messagesSent++;
        res.json(response);
      } catch (err) {
        this.errors++;
        this.logger.error('HTTP RPC handler error', { error: String(err) });
        res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } });
      }
    });
  }

  async start(): Promise<void> {
    if (this.running) throw new Error('HTTP transport already running');

    this.server = createServer(this.app);
    this.wss = new WebSocketServer({ server: this.server, path: '/ws' });
    this.setupWebSocketHandlers();

    await new Promise<void>((resolve, reject) => {
      this.server!.listen(this.config.port, this.config.host, resolve);
      this.server!.on('error', reject);
    });

    this.running = true;
    this.startTime = Date.now();
    this.logger.info('HTTP transport started', { url: `http://${this.config.host}:${this.config.port}` });
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;

    for (const ws of this.activeWsClients) {
      try { ws.close(1000, 'Server shutting down'); } catch { /* ignore */ }
    }
    this.activeWsClients.clear();

    await new Promise<void>((resolve) => { this.wss?.close(() => resolve()); });
    await new Promise<void>((resolve) => { this.server?.close(() => resolve()); });
    this.logger.info('HTTP transport stopped');
  }

  async send(response: MCPResponse): Promise<void> {
    // HTTP responses are sent inline in the /rpc handler.
    // This method handles broadcasting to WS clients.
    const msg = JSON.stringify(response);
    for (const ws of this.activeWsClients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(msg);
        this.messagesSent++;
      }
    }
  }

  async sendNotification(notification: MCPNotification): Promise<void> {
    const msg = JSON.stringify(notification);
    for (const ws of this.activeWsClients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(msg);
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

  private setupWebSocketHandlers(): void {
    if (!this.wss) return;

    this.wss.on('connection', (ws) => {
      this.activeWsClients.add(ws);
      this.logger.debug('WebSocket client connected', { total: this.activeWsClients.size });

      ws.on('message', (data) => {
        this.messagesReceived++;
        try {
          const msg = JSON.parse(data.toString()) as MCPRequest;
          if (this.requestHandler) {
            this.requestHandler(msg)
              .then((resp) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(resp)); })
              .catch((err) => { this.errors++; this.logger.error('WS handler error', { error: String(err) }); });
          }
        } catch {
          this.errors++;
        }
      });

      ws.on('close', () => {
        this.activeWsClients.delete(ws);
        this.logger.debug('WebSocket client disconnected', { remaining: this.activeWsClients.size });
      });

      ws.on('error', (err) => {
        this.errors++;
        this.activeWsClients.delete(ws);
        this.logger.error('WebSocket error', { error: err.message });
      });
    });
  }
}
