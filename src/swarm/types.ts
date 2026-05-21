/**
 * Buddy Swarm — Shared Types
 *
 * All types for the swarm system: topologies, agents, tasks,
 * messages, consensus, and persistence.
 */

import type { AgentType } from '../agents/types.js';

// ============================================================================
// Topology & Status Enums
// ============================================================================

/**
 * How agents are connected inside a swarm.
 *
 *   hierarchical     — queen → workers (tree structure)
 *   mesh             — every agent connected to every other agent
 *   adaptive         — starts hierarchical, can switch to mesh under load
 *   collective       — full mesh, no queen, decisions by consensus
 *   hierarchical-mesh — queen at top, workers in mesh among themselves (default)
 */
export type SwarmTopology =
  | 'hierarchical'
  | 'mesh'
  | 'adaptive'
  | 'collective'
  | 'hierarchical-mesh';

/** Lifecycle status of the swarm. */
export type SwarmStatus =
  | 'initializing'
  | 'active'
  | 'scaling'
  | 'degraded'
  | 'stopped';

/** Role of an agent within the swarm. */
export type SwarmAgentRole = 'queen' | 'worker' | 'specialist';

/** Message types exchanged on the message bus. */
export type SwarmMessageType =
  | 'task'
  | 'result'
  | 'status'
  | 'vote'
  | 'heartbeat';

/** Consensus algorithms available. */
export type ConsensusAlgorithm = 'majority' | 'raft' | 'gossip' | 'none';

/** Task priority levels. */
export type TaskPriority = 'low' | 'medium' | 'high' | 'critical';

/** Status of a task in the swarm pipeline. */
export type SwarmTaskStatus =
  | 'pending'
  | 'assigned'
  | 'running'
  | 'done'
  | 'failed';

// ============================================================================
// Configuration
// ============================================================================

export interface SwarmConfig {
  topology: SwarmTopology;
  maxAgents: number;
  consensusAlgorithm: ConsensusAlgorithm;
  communicationProtocol: 'direct' | 'message-bus' | 'pubsub';
  failureHandling: 'retry' | 'failover' | 'ignore';
  loadBalancing: boolean;
  autoScaling: boolean;
}

// ============================================================================
// Agent Representation Inside a Swarm
// ============================================================================

/** A swarm's view of an agent (wraps AgentManager state). */
export interface SwarmAgent {
  id: string;
  type: AgentType;
  role: SwarmAgentRole;
  /** Derived from AgentManager status. */
  status: 'active' | 'idle' | 'busy' | 'error';
  /** IDs of agents this agent is directly connected to (from topology). */
  connections: string[];
  /** Number of tasks currently assigned to this agent. */
  taskCount: number;
}

// ============================================================================
// Messages
// ============================================================================

export interface SwarmMessage {
  id: string;
  from: string;    // sender agent ID (or 'queen' / 'system')
  to: string;      // recipient agent ID or 'broadcast'
  type: SwarmMessageType;
  payload: unknown;
  timestamp: Date;
}

// ============================================================================
// Tasks
// ============================================================================

export interface SwarmTask {
  id: string;
  description: string;
  /** If set, only agents of this type can handle the task. */
  agentType?: AgentType;
  priority: TaskPriority;
  /** Task IDs that must complete before this task starts. */
  dependencies: string[];
  status: SwarmTaskStatus;
  assignedTo?: string;
  createdAt: Date;
  startedAt?: Date;
  completedAt?: Date;
  result?: SwarmTaskResult;
}

export interface SwarmTaskResult {
  taskId: string;
  agentId: string;
  status: 'completed' | 'failed';
  output: unknown;
  error?: string;
  duration: number;
}

// ============================================================================
// Metrics
// ============================================================================

export interface SwarmMetrics {
  agentCount: number;
  tasksCompleted: number;
  tasksFailed: number;
  avgTaskDuration: number;
  totalTokensUsed: number;
  uptimeMs: number;
}

// ============================================================================
// Swarm State (in-memory)
// ============================================================================

export interface SwarmState {
  swarmId: string;
  status: SwarmStatus;
  config: SwarmConfig;
  agents: SwarmAgent[];
  tasks: SwarmTask[];
  createdAt: Date;
  lastActivityAt: Date;
  metrics: SwarmMetrics;
}

// ============================================================================
// Persisted Record (JSON-safe — dates as ISO strings, pid for orphan detection)
// ============================================================================

export interface PersistedSwarmTask {
  id: string;
  description: string;
  agentType?: AgentType;
  priority: TaskPriority;
  dependencies: string[];
  status: SwarmTaskStatus;
  assignedTo?: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  result?: SwarmTaskResult;
}

export interface SwarmRecord {
  swarmId: string;
  status: SwarmStatus;
  config: SwarmConfig;
  agents: SwarmAgent[];
  tasks: PersistedSwarmTask[];
  createdAt: string;
  lastActivityAt: string;
  metrics: SwarmMetrics;
  /** Host PID recorded at init — used for orphan detection on reload. */
  pid: number;
}

// ============================================================================
// Topology Graph
// ============================================================================

export interface TopologyGraph {
  nodes: string[];                 // agent IDs
  edges: Map<string, string[]>;    // agentId → list of connected agentIds
}

// ============================================================================
// Consensus
// ============================================================================

export interface ConsensusProposal {
  proposalId: string;
  payload: unknown;
  proposedBy: string;
}

export interface ConsensusVote {
  agentId: string;
  decision: 'approve' | 'reject';
  reason?: string;
}

export interface ConsensusResult {
  proposalId: string;
  reached: boolean;
  decision: unknown;
  votes: ConsensusVote[];
  algorithm: ConsensusAlgorithm;
}

// ============================================================================
// Options
// ============================================================================

export interface SwarmInitOptions {
  topology?: SwarmTopology;
  maxAgents?: number;
  config?: Partial<SwarmConfig>;
}

export interface ExecuteTasksOptions {
  /** Max tasks to run at once (default: all in parallel). */
  concurrency?: number;
  /** Memory namespace forwarded to agent workers. */
  namespace?: string;
}
