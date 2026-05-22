/**
 * Buddy Agent System — Shared Types
 *
 * All types for the agent system: agent config, state, lifecycle,
 * messages, pool, manager, and metrics.
 */

// ============================================================================
// Core Agent Enums
// ============================================================================

export type AgentType =
  | 'coder'
  | 'tester'
  | 'reviewer'
  | 'architect'
  | 'security'
  | 'devops'
  | 'researcher'
  | 'docs'
  | 'frontend'
  | 'backend'
  | 'orchestrator';

export const AGENT_TYPES: AgentType[] = [
  'coder', 'tester', 'reviewer', 'architect',
  'security', 'devops', 'researcher', 'docs',
  'frontend', 'backend', 'orchestrator',
];

/**
 * Lifecycle states for an agent process.
 *
 * State machine:
 *   spawning → idle → busy → idle (loop)
 *                          → error → terminated
 *              idle → terminated
 *              busy → terminated
 */
export type AgentStatus =
  | 'spawning'
  | 'idle'
  | 'busy'
  | 'error'
  | 'terminated';

/**
 * Role of the agent within a swarm.
 *   coordinator — orchestrates other agents (used by architect in swarms)
 *   worker      — executes tasks directly
 *   specialist  — focused expert called by coordinator
 */
export type AgentRole = 'coordinator' | 'worker' | 'specialist';

// ============================================================================
// Configuration
// ============================================================================

export interface AgentConfig {
  id: string;
  type: AgentType;
  role?: AgentRole;
  task?: string;
  namespace?: string;
  maxTokens?: number;
  provider?: string;
  metadata?: Record<string, unknown>;
}

export interface SpawnOptions {
  namespace?: string;
  maxTokens?: number;
  provider?: string;
  role?: AgentRole;
  metadata?: Record<string, unknown>;
}

// ============================================================================
// Runtime State
// ============================================================================

export interface AgentState {
  id: string;
  type: AgentType;
  status: AgentStatus;
  role: AgentRole;
  currentTask?: string;
  namespace?: string;
  startedAt: Date;
  lastActivityAt: Date;
  completedTasks: number;
  failedTasks: number;
  totalTokensUsed: number;
  pid?: number;
}

// ============================================================================
// IPC Messages (child process ↔ parent)
// ============================================================================

export type AgentMessageType = 'task' | 'result' | 'error' | 'status' | 'terminate';

export interface AgentMessage {
  type: AgentMessageType;
  agentId: string;
  payload: unknown;
  /** ISO string — Date is not JSON-serializable over IPC */
  timestamp: string;
}

// --------------------------------------------------------------------------
// Payload shapes
// --------------------------------------------------------------------------

export interface AgentTaskPayload {
  taskId: string;
  description: string;
  namespace?: string;
  maxTokens?: number;
  /** Memory context snippets injected from Phase 6 */
  context?: string[];
}

export interface AgentResultPayload {
  taskId: string;
  result: string;
  tokensUsed: number;
  durationMs: number;
}

export interface AgentErrorPayload {
  taskId?: string;
  message: string;
  code?: string;
}

export interface AgentStatusPayload {
  status: AgentStatus;
}

// ============================================================================
// Agent Definition (system prompt + capabilities)
// ============================================================================

export interface AgentDefinition {
  type: AgentType;
  role: AgentRole;
  systemPrompt: string;
  capabilities: string[];
}

// ============================================================================
// Metrics
// ============================================================================

export interface AgentMetrics {
  totalAgents: number;
  idleAgents: number;
  busyAgents: number;
  errorAgents: number;
  terminatedAgents: number;
  totalTasksCompleted: number;
  totalTasksFailed: number;
  totalTokensUsed: number;
}
