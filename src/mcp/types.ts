/**
 * Buddy MCP Server — Shared Types
 *
 * All types used across the MCP server: protocol, transport,
 * tools, sessions, connection pool, and logging.
 */

// ============================================================================
// JSON-RPC 2.0 Protocol Types
// ============================================================================

export type JsonRpcVersion = '2.0';

export type RequestId = string | number | null;

export interface MCPMessage {
  jsonrpc: JsonRpcVersion;
}

export interface MCPRequest extends MCPMessage {
  id: RequestId;
  method: string;
  params?: Record<string, unknown>;
}

export interface MCPNotification extends MCPMessage {
  method: string;
  params?: Record<string, unknown>;
}

export interface MCPError {
  code: number;
  message: string;
  data?: unknown;
}

export interface MCPResponse extends MCPMessage {
  id: RequestId;
  result?: unknown;
  error?: MCPError;
}

// ============================================================================
// MCP Protocol Metadata
// ============================================================================

export interface MCPProtocolVersion {
  major: number;
  minor: number;
  patch: number;
}

export interface MCPCapabilities {
  logging?: { level?: string };
  tools?: { listChanged?: boolean };
  resources?: { listChanged?: boolean; subscribe?: boolean };
  prompts?: { listChanged?: boolean };
}

export interface MCPClientInfo {
  name: string;
  version: string;
}

export interface MCPInitializeParams {
  protocolVersion: string;
  capabilities?: MCPCapabilities;
  clientInfo?: MCPClientInfo;
}

export interface MCPInitializeResult {
  protocolVersion: string;
  capabilities: MCPCapabilities;
  serverInfo: { name: string; version: string };
}

// ============================================================================
// Error Codes
// ============================================================================

export const ErrorCodes = {
  ParseError:      -32700,
  InvalidRequest:  -32600,
  MethodNotFound:  -32601,
  InvalidParams:   -32602,
  InternalError:   -32603,
  // MCP-specific
  ToolNotFound:    -32001,
  ToolExecError:   -32002,
  Unauthorized:    -32003,
  RateLimited:     -32004,
  SessionNotFound: -32005,
} as const;

export class MCPServerError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    public readonly data?: unknown
  ) {
    super(message);
    this.name = 'MCPServerError';
  }
}

// ============================================================================
// Transport Types
// ============================================================================

export type TransportType = 'stdio' | 'http' | 'websocket';

export interface TransportHealthStatus {
  healthy: boolean;
  type: TransportType;
  uptime: number;
  messagesReceived: number;
  messagesSent: number;
  errors: number;
}

export type RequestHandler = (request: MCPRequest) => Promise<MCPResponse>;
export type NotificationHandler = (notification: MCPNotification) => void;

export interface ITransport {
  readonly type: TransportType;
  start(): Promise<void>;
  stop(): Promise<void>;
  send(response: MCPResponse): Promise<void>;
  sendNotification(notification: MCPNotification): Promise<void>;
  setRequestHandler(handler: RequestHandler): void;
  setNotificationHandler(handler: NotificationHandler): void;
  getHealthStatus(): TransportHealthStatus;
}

// ============================================================================
// Tool Types
// ============================================================================

export type JSONSchema = Record<string, unknown>;

export type ToolHandler = (input: unknown, context?: ToolContext) => Promise<unknown>;

export interface ToolContext {
  sessionId: string;
  requestId: RequestId;
  orchestrator?: unknown;
  swarmCoordinator?: unknown;
}

export interface ToolCallResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface ToolRegistrationOptions {
  override?: boolean;
  validate?: boolean;
}

export interface MCPTool {
  name: string;
  description: string;
  inputSchema: JSONSchema;
  handler: ToolHandler;
  category?: string;
  tags?: string[];
  cacheable?: boolean;
  cacheTTL?: number;
}

// ============================================================================
// Session Types
// ============================================================================

export type SessionState = 'connecting' | 'initializing' | 'active' | 'closing' | 'closed';

export interface SessionMetrics {
  requestCount: number;
  errorCount: number;
  avgResponseTime: number;
  lastResponseTime: number;
}

export interface MCPSession {
  id: string;
  transport: TransportType;
  state: SessionState;
  createdAt: Date;
  lastActivityAt: Date;
  isInitialized: boolean;
  clientInfo?: MCPClientInfo;
  capabilities?: MCPCapabilities;
  metrics: SessionMetrics;
}

// ============================================================================
// Connection Pool Types
// ============================================================================

export type ConnectionState = 'idle' | 'busy' | 'draining' | 'closed';

export interface PooledConnection {
  id: string;
  transport: TransportType;
  state: ConnectionState;
  createdAt: Date;
  lastUsedAt: Date;
  useCount: number;
  acquire(): void;
  release(): void;
  isExpired(idleTimeout: number): boolean;
}

export interface ConnectionPoolStats {
  total: number;
  idle: number;
  busy: number;
  waiting: number;
  created: number;
  destroyed: number;
}

export interface ConnectionPoolConfig {
  maxConnections: number;
  minConnections: number;
  idleTimeout: number;
  acquireTimeout: number;
  maxWaitingClients: number;
  evictionRunInterval: number;
}

export interface IConnectionPool {
  acquire(transport: TransportType): Promise<PooledConnection>;
  release(connectionId: string): void;
  destroy(connectionId: string): void;
  getStats(): ConnectionPoolStats;
  shutdown(): Promise<void>;
}

// ============================================================================
// Server Config & Metrics
// ============================================================================

export interface MCPServerConfig {
  name: string;
  version: string;
  transport: TransportType;
  host: string;
  port: number;
  enableMetrics: boolean;
  enableCaching: boolean;
  cacheTTL: number;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  requestTimeout: number;
  maxRequestSize: number;
}

export interface MCPServerMetrics {
  uptime: number;
  startTime: Date;
  requestsTotal: number;
  requestsSuccessful: number;
  requestsFailed: number;
  activeSessions: number;
  toolsRegistered: number;
  avgResponseTime: number;
  transport: TransportType;
}

// ============================================================================
// Auth
// ============================================================================

export interface AuthConfig {
  enabled: boolean;
  apiKey?: string;
  allowedOrigins?: string[];
}

// ============================================================================
// Logger Interface
// ============================================================================

export interface ILogger {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
}

export function createConsoleLogger(level: MCPServerConfig['logLevel'] = 'info'): ILogger {
  const levels = { debug: 0, info: 1, warn: 2, error: 3 };
  const minLevel = levels[level];
  return {
    debug: (msg, meta) => { if (minLevel <= 0) console.debug(`[DEBUG] ${msg}`, meta ?? ''); },
    info:  (msg, meta) => { if (minLevel <= 1) console.info(`[INFO]  ${msg}`, meta ?? ''); },
    warn:  (msg, meta) => { if (minLevel <= 2) console.warn(`[WARN]  ${msg}`, meta ?? ''); },
    error: (msg, meta) => { if (minLevel <= 3) console.error(`[ERROR] ${msg}`, meta ?? ''); },
  };
}
