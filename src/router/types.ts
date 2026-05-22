/**
 * Buddy Router — Shared Types
 *
 * All types for the router, task queue, task tracker, and bandit.
 */

// ============================================================================
// Agent + Task Enums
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

export type TaskType =
  | 'code'
  | 'test'
  | 'review'
  | 'research'
  | 'docs'
  | 'deploy'
  | 'security'
  | 'general';

export const TASK_TYPES: TaskType[] = [
  'code', 'test', 'review', 'research',
  'docs', 'deploy', 'security', 'general',
];

export type TaskPriority = 'low' | 'medium' | 'high' | 'critical';
export const TASK_PRIORITIES: TaskPriority[] = ['low', 'medium', 'high', 'critical'];

export type TaskStatus =
  | 'pending'
  | 'routing'
  | 'assigned'
  | 'running'
  | 'done'
  | 'failed'
  | 'cancelled';

export type SwarmTopology =
  | 'hierarchical'
  | 'mesh'
  | 'adaptive'
  | 'collective'
  | 'hierarchical-mesh';

// ============================================================================
// Route Result
// ============================================================================

/**
 * Result of routing a task description to agent(s).
 */
export interface RouteResult {
  /** One or more agents that should handle this task. */
  agents: AgentType[];
  /** Whether this requires a swarm (>1 agent working together). */
  useSwarm: boolean;
  /** Suggested swarm topology when useSwarm is true. */
  topology?: SwarmTopology;
  /** Confidence score 0–1. */
  confidence: number;
  /** Human-readable reason for the routing decision. */
  reason: string;
  /** Inferred task type used for bandit lookup. */
  taskType: TaskType;
}

// ============================================================================
// Task
// ============================================================================

export interface Task {
  /** Unique task ID. */
  id: string;
  /** Natural language task description. */
  description: string;
  /** Inferred or explicit task type. */
  type: TaskType;
  /** Lifecycle status. */
  status: TaskStatus;
  /** Execution priority. */
  priority: TaskPriority;
  /** Agent IDs assigned to this task. */
  assignedAgents: string[];
  /** Route result from the router (set after routing). */
  routeResult?: RouteResult;
  /** Optional deadline ISO string. */
  deadline?: string;
  /** Arbitrary caller metadata. */
  metadata?: Record<string, unknown>;
  /** Completion result payload. */
  result?: unknown;
  /** Failure error message. */
  error?: string;
  /** Progress 0–100 (optional). */
  progress?: number;
  createdAt: Date;
  updatedAt: Date;
  startedAt?: Date;
  completedAt?: Date;
}

// ============================================================================
// Bandit Stats
// ============================================================================

export interface AgentTaskStats {
  successes: number;
  failures: number;
  totalDurationMs: number;
  /** Number of completed attempts (successes + failures). */
  total: number;
  lastUpdated: string;
}

/** key: `${agentType}::${taskType}` */
export type BanditStatsMap = Record<string, AgentTaskStats>;

export interface BanditState {
  stats: BanditStatsMap;
  /** Total routing decisions made (used by UCB1 global term). */
  totalDecisions: number;
  version: string;
}

// ============================================================================
// Router Stats
// ============================================================================

export interface RouterStats {
  totalRouted: number;
  swarmRouted: number;
  singleAgentRouted: number;
  avgConfidence: number;
  topAgents: Array<{ agent: AgentType; count: number }>;
}

// ============================================================================
// Route Options
// ============================================================================

export interface RouteOptions {
  /** Force a specific task type instead of inferring it. */
  forceType?: TaskType;
  /** Force a specific agent type (skip pattern + bandit). */
  forceAgent?: AgentType;
  /** Minimum confidence threshold — route returns 'general' fallback if below. */
  minConfidence?: number;
}
