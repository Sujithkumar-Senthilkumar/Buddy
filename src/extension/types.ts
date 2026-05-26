/**
 * Buddy VS Code Extension — Shared Types (Phase 14)
 *
 * All types used across the extension: MCP client, chat participant,
 * event hooks, sidebar panel, and webview messaging.
 */

// ============================================================================
// MCP Client Types
// ============================================================================

export interface MCPClientConfig {
  /** Absolute path to server-entry.ts */
  serverPath: string;
  /** Timeout for individual tool calls (ms) */
  callTimeoutMs?: number;
  /** Log channel for debug output */
  logChannel?: import('vscode').OutputChannel;
  /** Extra environment variables injected into the MCP server process */
  env?: Record<string, string>;
}

export type MCPClientStatus = 'stopped' | 'starting' | 'ready' | 'error';

/**
 * Shared interface implemented by both MCPClient (child-process) and
 * InProcessMCPClient.  All extension consumers (chat-participant,
 * event-hooks, sidebar panel) depend on this rather than the concrete class.
 */
export interface IBuddyClient {
  readonly status: MCPClientStatus;
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(): Promise<void>;
  tool(name: string, args: Record<string, unknown>): Promise<unknown>;
  on(event: 'statusChanged', listener: (status: MCPClientStatus) => void): this;
  on(event: string, listener: (...args: unknown[]) => void): this;
}

export interface MCPCallResult {
  success: boolean;
  data?: unknown;
  error?: string;
}

// ============================================================================
// Agent / Swarm / Memory Data (mirrored from MCP tool responses)
// ============================================================================

export type AgentType =
  | 'coder' | 'tester' | 'reviewer' | 'architect'
  | 'security' | 'devops' | 'researcher' | 'docs'
  | 'frontend' | 'backend';

export type AgentStatus = 'idle' | 'busy' | 'done' | 'error' | 'terminated';

export interface AgentInfo {
  id: string;
  type: AgentType;
  status: AgentStatus;
  currentTask?: string;
  startedAt: string;
  totalTokensUsed?: number;
}

export type SwarmTopology = 'hierarchical' | 'mesh' | 'adaptive' | 'collective' | 'hierarchical-mesh';
export type SwarmStatus = 'initializing' | 'active' | 'scaling' | 'degraded' | 'stopped' | 'running';

export interface SwarmInfo {
  swarmId: string;
  topology: SwarmTopology;
  status: SwarmStatus;
  agentCount: number;
  activeTasks: number;
}

export interface MemoryItem {
  id: string;
  content: string;
  type: string;
  agentId?: string;
  namespace?: string;
  timestamp: string;
  similarity?: number;
}

export interface SystemHealth {
  status: string;
  uptime: number;
  sessions: number;
  tools: number;
}

// ============================================================================
// Route / Task Result (from tasks/create)
// ============================================================================

export interface RouteResult {
  taskId: string;
  description: string;
  agents: AgentType[];
  useSwarm: boolean;
  topology?: SwarmTopology;
  confidence: number;
  reason: string;
  status: string;
}

// ============================================================================
// Webview ↔ Extension Host Messaging
// ============================================================================

/** Messages sent FROM the extension host TO the sidebar webview */
export type ExtensionToWebviewMessage =
  | { command: 'agents';      data: AgentInfo[] }
  | { command: 'swarm';       data: SwarmInfo | null }
  | { command: 'memory';      data: MemoryItem[] }
  | { command: 'health';      data: SystemHealth }
  | { command: 'mcpStatus';   data: MCPClientStatus }
  | { command: 'error';       data: string };

/** Messages sent FROM the sidebar webview TO the extension host */
export type WebviewToExtensionMessage =
  | { command: 'getStatus' }
  | { command: 'getAgents' }
  | { command: 'getSwarmStatus' }
  | { command: 'getMemory'; query?: string }
  | { command: 'getHealth' }
  | { command: 'spawnAgent'; agentType: AgentType; task: string }
  | { command: 'terminateAgent'; agentId: string }
  | { command: 'initSwarm'; topology: SwarmTopology; maxAgents: number }
  | { command: 'refresh' };

// ============================================================================
// Buddy Extension Config
// ============================================================================

export interface BuddyConfig {
  /** Enable SONA learning (default: true) */
  sonaEnabled: boolean;
  /** Auto-start MCP server on extension activate (default: true) */
  autoStart: boolean;
  /** Max agents allowed to run concurrently */
  maxAgents: number;
  /** Default swarm topology */
  defaultTopology: SwarmTopology;
  /** Log level for MCP server */
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export const DEFAULT_BUDDY_CONFIG: BuddyConfig = {
  sonaEnabled:       true,
  autoStart:         true,
  maxAgents:         10,
  defaultTopology:   'hierarchical',
  logLevel:          'info',
};
