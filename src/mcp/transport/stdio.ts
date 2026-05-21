/**
 * Buddy MCP — Stdio Transport
 *
 * Reads JSON-RPC messages from stdin line-by-line, writes to stdout.
 * Default transport — used by VS Code MCP config.
 */

import { EventEmitter } from 'events';
import * as readline from 'readline';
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

export class StdioTransport extends EventEmitter implements ITransport {
  public readonly type: TransportType = 'stdio';

  private requestHandler?: RequestHandler;
  private notificationHandler?: NotificationHandler;
  private rl?: readline.Interface;
  private running = false;
  private startTime?: number;

  private messagesReceived = 0;
  private messagesSent = 0;
  private errors = 0;

  constructor(private readonly logger: ILogger) {
    super();
  }

  setRequestHandler(handler: RequestHandler): void { this.requestHandler = handler; }
  setNotificationHandler(handler: NotificationHandler): void { this.notificationHandler = handler; }

  async start(): Promise<void> {
    if (this.running) throw new Error('Stdio transport already running');

    this.running = true;
    this.startTime = Date.now();
    this.logger.info('Stdio transport started');

    this.rl = readline.createInterface({
      input: process.stdin,
      crlfDelay: Infinity,
      terminal: false,
    });

    this.rl.on('line', (line) => this.handleLine(line.trim()));
    this.rl.on('close', () => this.handleClose());
    process.stdin.on('error', (err) => this.handleError(err));
  }

  async stop(): Promise<void> {
    this.running = false;
    this.rl?.close();
    this.logger.info('Stdio transport stopped');
  }

  async send(response: MCPResponse): Promise<void> {
    const json = JSON.stringify(response);
    process.stdout.write(json + '\n');
    this.messagesSent++;
  }

  async sendNotification(notification: MCPNotification): Promise<void> {
    const json = JSON.stringify(notification);
    process.stdout.write(json + '\n');
    this.messagesSent++;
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

  private handleLine(line: string): void {
    if (!line) return;
    this.messagesReceived++;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.errors++;
      this.logger.warn('Failed to parse JSON line', { line: line.slice(0, 200) });
      return;
    }

    const msg = parsed as Record<string, unknown>;

    if (msg['id'] !== undefined && this.requestHandler) {
      this.requestHandler(msg as unknown as MCPRequest)
        .then((resp) => this.send(resp))
        .catch((err) => {
          this.errors++;
          this.logger.error('Request handler error', { error: String(err) });
        });
    } else if (msg['id'] === undefined && this.notificationHandler) {
      this.notificationHandler(msg as unknown as MCPNotification);
    }
  }

  private handleClose(): void {
    this.running = false;
    this.logger.info('Stdio transport closed');
    this.emit('close');
  }

  private handleError(err: Error): void {
    this.errors++;
    this.logger.error('Stdio transport error', { error: err.message });
    this.emit('error', err);
  }
}
