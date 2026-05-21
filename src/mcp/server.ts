/**
 * Buddy MCP Server
 *
 * Central nervous system — all requests go through here.
 * Wires together transport, tool registry, session manager,
 * and connection pool. Exposes the MCP JSON-RPC protocol.
 */

import { EventEmitter } from 'events';
import {
  MCPServerConfig,
  MCPRequest,
  MCPResponse,
  MCPSession,
  MCPTool,
  MCPServerMetrics,
  MCPServerError,
  MCPInitializeParams,
  MCPInitializeResult,
  ErrorCodes,
  ILogger,
  ToolContext,
  createConsoleLogger,
} from './types.js';
import { ToolRegistry, createToolRegistry } from './tool-registry.js';
import { SessionManager, createSessionManager } from './session-manager.js';
import { ConnectionPool, createConnectionPool } from './connection-pool.js';
import { RateLimiter, createRateLimiter } from './rate-limiter.js';
import { createTransport } from './transport/index.js';
import type { ITransport } from './types.js';

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULT_CONFIG: MCPServerConfig = {
  name: 'Buddy MCP Server',
  version: '0.1.0',
  transport: 'stdio',
  host: 'localhost',
  port: 3000,
  enableMetrics: true,
  enableCaching: true,
  cacheTTL: 10_000,
  logLevel: 'info',
  requestTimeout: 30_000,
  maxRequestSize: 10 * 1024 * 1024,
};

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export class MCPServer extends EventEmitter {
  private readonly config: MCPServerConfig;
  private readonly toolRegistry: ToolRegistry;
  private readonly sessionManager: SessionManager;
  private readonly connectionPool: ConnectionPool;
  private readonly rateLimiter: RateLimiter;
  private transport?: ITransport;
  private running = false;
  private startTime?: Date;

  private stats = { total: 0, successful: 0, failed: 0 };

  constructor(config: Partial<MCPServerConfig> = {}, private readonly logger: ILogger = createConsoleLogger(config.logLevel ?? 'info')) {
    super();
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.toolRegistry = createToolRegistry(logger);
    this.sessionManager = createSessionManager(logger);
    this.connectionPool = createConnectionPool(logger);
    this.rateLimiter = createRateLimiter();
    this.registerBuiltinTools();
  }

  // ---------------------------------------------------------------------------
  // Built-in System Tools
  // ---------------------------------------------------------------------------

  private registerBuiltinTools(): void {
    this.toolRegistry.registerMany([
      {
        name: 'system/info',
        description: 'Get Buddy MCP server information (name, version, transport)',
        inputSchema: { type: 'object', properties: {} },
        handler: async () => ({
          name: this.config.name,
          version: this.config.version,
          transport: this.config.transport,
          node: process.version,
          platform: process.platform,
        }),
        category: 'system',
        tags: ['system'],
        cacheable: true,
        cacheTTL: 30_000,
      },
      {
        name: 'system/health',
        description: 'Get server health status and uptime',
        inputSchema: { type: 'object', properties: {} },
        handler: async () => ({
          status: 'ok',
          uptime: this.startTime ? Date.now() - this.startTime.getTime() : 0,
          sessions: this.sessionManager.getSessions().length,
          tools: this.toolRegistry.listTools().length,
        }),
        category: 'system',
        tags: ['system', 'health'],
      },
      {
        name: 'system/metrics',
        description: 'Get server performance metrics',
        inputSchema: { type: 'object', properties: {} },
        handler: async () => this.getMetrics(),
        category: 'system',
        tags: ['system', 'metrics'],
      },
    ]);
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  async start(): Promise<void> {
    if (this.running) throw new Error('Server already running');

    this.logger.info('Starting Buddy MCP Server', { transport: this.config.transport, version: this.config.version });

    this.transport = createTransport(this.config, this.logger);

    // Create a session for this transport connection
    const session = this.sessionManager.createSession(this.config.transport);

    this.transport.setRequestHandler((req) => this.handleRequest(req, session.id));

    await this.transport.start();
    this.running = true;
    this.startTime = new Date();

    this.logger.info('Buddy MCP Server started', {
      transport: this.config.transport,
      ...(this.config.transport !== 'stdio' ? { host: this.config.host, port: this.config.port } : {}),
    });

    this.emit('started');
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;

    await this.transport?.stop();
    this.sessionManager.shutdown();
    await this.connectionPool.shutdown();

    this.logger.info('Buddy MCP Server stopped');
    this.emit('stopped');
  }

  // ---------------------------------------------------------------------------
  // Tool Management
  // ---------------------------------------------------------------------------

  registerTool(tool: MCPTool): boolean {
    return this.toolRegistry.register(tool);
  }

  registerTools(tools: MCPTool[]): { registered: number; failed: string[] } {
    return this.toolRegistry.registerMany(tools);
  }

  /**
   * Remove a previously registered tool by name.
   * Used by PluginLoader.unload() to reverse plugin tool contributions.
   * Returns false if no tool with that name is registered.
   */
  unregisterTool(name: string): boolean {
    return this.toolRegistry.unregister(name);
  }

  // ---------------------------------------------------------------------------
  // Request Handling
  // ---------------------------------------------------------------------------

  private async handleRequest(req: MCPRequest, sessionId: string): Promise<MCPResponse> {
    const start = performance.now();
    this.stats.total++;

    // Rate limit check
    if (!this.rateLimiter.check(sessionId)) {
      this.stats.failed++;
      return {
        jsonrpc: '2.0',
        id: req.id,
        error: { code: ErrorCodes.RateLimited, message: 'Rate limit exceeded. Try again later.' },
      };
    }

    try {
      const result = await this.routeRequest(req, sessionId);
      const elapsed = Math.round(performance.now() - start);
      this.stats.successful++;
      this.sessionManager.touchSession(sessionId, elapsed);
      return { jsonrpc: '2.0', id: req.id, result };
    } catch (err) {
      this.stats.failed++;
      this.sessionManager.recordSessionError(sessionId);

      if (err instanceof MCPServerError) {
        return { jsonrpc: '2.0', id: req.id, error: { code: err.code, message: err.message, data: err.data } };
      }

      const message = err instanceof Error ? err.message : String(err);
      this.logger.error('Unhandled request error', { method: req.method, error: message });
      return { jsonrpc: '2.0', id: req.id, error: { code: ErrorCodes.InternalError, message: 'Internal server error' } };
    }
  }

  private async routeRequest(req: MCPRequest, sessionId: string): Promise<unknown> {
    const { method, params } = req;

    switch (method) {
      case 'initialize':
        return this.handleInitialize(req, sessionId);

      case 'tools/list':
        return { tools: this.toolRegistry.getToolsForMCP() };

      case 'tools/call': {
        const p = params as { name?: string; arguments?: unknown } | undefined;
        if (!p?.name) throw new MCPServerError(ErrorCodes.InvalidParams, 'Missing tool name');
        if (!this.toolRegistry.hasTool(p.name)) throw new MCPServerError(ErrorCodes.ToolNotFound, `Tool not found: ${p.name}`);

        const ctx: ToolContext = { sessionId, requestId: req.id };
        return this.toolRegistry.execute(p.name, p.arguments, ctx);
      }

      case 'ping':
        return { pong: true, timestamp: new Date().toISOString() };

      case 'system/status':
        return this.getStatus();

      default:
        throw new MCPServerError(ErrorCodes.MethodNotFound, `Method not found: ${method}`);
    }
  }

  private handleInitialize(req: MCPRequest, sessionId: string): MCPInitializeResult {
    const params = req.params as MCPInitializeParams | undefined;
    this.sessionManager.initializeSession(sessionId, params?.clientInfo, params?.capabilities);

    return {
      protocolVersion: '2024-11-05',
      capabilities: {
        logging: { level: this.config.logLevel },
        tools: { listChanged: true },
        resources: { listChanged: false, subscribe: false },
        prompts: { listChanged: false },
      },
      serverInfo: { name: this.config.name, version: this.config.version },
    };
  }

  // ---------------------------------------------------------------------------
  // Metrics & Status
  // ---------------------------------------------------------------------------

  getMetrics(): MCPServerMetrics {
    const sessions = this.sessionManager.getSessions();
    return {
      uptime: this.startTime ? Date.now() - this.startTime.getTime() : 0,
      startTime: this.startTime ?? new Date(),
      requestsTotal: this.stats.total,
      requestsSuccessful: this.stats.successful,
      requestsFailed: this.stats.failed,
      activeSessions: sessions.length,
      toolsRegistered: this.toolRegistry.listTools().length,
      avgResponseTime: sessions.reduce((sum, s) => sum + s.metrics.avgResponseTime, 0) / Math.max(sessions.length, 1),
      transport: this.config.transport,
    };
  }

  private getStatus(): Record<string, unknown> {
    return {
      name: this.config.name,
      version: this.config.version,
      running: this.running,
      transport: this.config.transport,
      metrics: this.getMetrics(),
      sessions: this.sessionManager.getStats(),
      pool: this.connectionPool.getStats(),
      tools: this.toolRegistry.getStats(),
    };
  }

  getSessions(): MCPSession[] { return this.sessionManager.getSessions(); }
  getSession(id: string): MCPSession | undefined { return this.sessionManager.getSession(id); }
  isRunning(): boolean { return this.running; }
}

export function createMCPServer(config?: Partial<MCPServerConfig>, logger?: ILogger): MCPServer {
  return new MCPServer(config, logger);
}
