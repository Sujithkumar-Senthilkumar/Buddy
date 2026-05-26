/**
 * Buddy Swarm — Swarm Coordinator
 *
 * Central orchestrator for all swarms. Wires together:
 *   AgentManager (Phase 4)  — spawn / terminate real agent processes
 *   MessageBus              — inter-agent communication
 *   TopologyManager         — connection graph per topology type
 *   QueenCoordinator        — task assignment + parallel execution
 *   Consensus (majority / raft / gossip) — result validation
 *
 * State persistence:
 *   Active swarms are written to `.buddy/swarm/swarm-state.json`.
 *   On every load, orphaned swarms (whose host PID has exited) are
 *   reconciled to 'stopped' so status checks never see ghost entries.
 *   Falls back to a 24h TTL for records without a PID (legacy).
 *
 * Scaling semantics (Ruflo#1799 lesson):
 *   scale(swarmId, 'coder', 3) sets the TARGET count to 3, not +3.
 *   This prevents double-spawning bugs when scale() is called twice.
 *
 * Used by:
 *   src/tools/swarm-tools.ts  (MCP swarm/* tools — Phase 2 stubs → wired here)
 *   src/router/router.ts      (Phase 3: routes complex tasks to a swarm)
 */

import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

import { getAgentManager } from '../agents/index.js';
import type { AgentManager } from '../agents/agent-manager.js';
import type { AgentType } from '../agents/types.js';

import { createMessageBus }       from './message-bus.js';
import { createTopologyManager }  from './topology-manager.js';
import { createQueenCoordinator } from './queen-coordinator.js';
import { createMajorityConsensus } from './consensus/majority.js';
import { createRaftConsensus }    from './consensus/raft.js';
import { createGossipConsensus }  from './consensus/gossip.js';

import type { MessageBus }        from './message-bus.js';
import type { TopologyManager }   from './topology-manager.js';
import type { QueenCoordinator }  from './queen-coordinator.js';
import { getBuddyDir } from '../utils/workspace-root.js';
import type {
  ConsensusAlgorithm,
  ConsensusProposal,
  ConsensusResult,
  ExecuteTasksOptions,
  PersistedSwarmTask,
  SwarmAgent,
  SwarmAgentRole,
  SwarmConfig,
  SwarmInitOptions,
  SwarmMetrics,
  SwarmRecord,
  SwarmState,
  SwarmStatus,
  SwarmTask,
  SwarmTaskResult,
  SwarmTopology,
} from './types.js';

// ============================================================================
// Constants
// ============================================================================

const getSwarmDir   = () => getBuddyDir('swarm');
const STATE_FILE    = 'swarm-state.json';
const ORPHAN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// ============================================================================
// Persistence store shape
// ============================================================================

interface SwarmStore {
  swarms:  Record<string, SwarmRecord>;
  version: string;
}

// ============================================================================
// Default configuration
// ============================================================================

const DEFAULT_CONFIG: SwarmConfig = {
  topology:              'hierarchical-mesh',
  maxAgents:             15,
  consensusAlgorithm:    'majority',
  communicationProtocol: 'message-bus',
  failureHandling:       'retry',
  loadBalancing:         true,
  autoScaling:           false,
};

// ============================================================================
// In-memory swarm context (one per active swarm)
// ============================================================================

interface SwarmContext {
  state:    SwarmState;
  bus:      MessageBus;
  topology: TopologyManager;
  queen:    QueenCoordinator;
}

// ============================================================================
// SwarmCoordinator
// ============================================================================

export class SwarmCoordinator extends EventEmitter {
  /** Live swarm contexts keyed by swarmId. */
  private readonly contexts = new Map<string, SwarmContext>();

  private readonly agentManager: AgentManager;

  constructor(agentManager?: AgentManager) {
    super();
    this.agentManager = agentManager ?? getAgentManager();
  }

  // --------------------------------------------------------------------------
  // Persistence helpers
  // --------------------------------------------------------------------------

  private storeDir():  string { return resolve(getSwarmDir()); }
  private storePath(): string { return join(this.storeDir(), STATE_FILE); }

  private ensureDir(): void {
    if (!existsSync(this.storeDir())) {
      mkdirSync(this.storeDir(), { recursive: true, mode: 0o700 });
    }
  }

  /**
   * Liveness probe using signal 0.
   *   ESRCH  → process does not exist (dead)
   *   EPERM  → process exists but owned by another user (alive)
   *   no err → process alive
   */
  private isPidAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'EPERM';
    }
  }

  /**
   * Walk running swarms and mark orphans as 'stopped'.
   * Orphan = swarm whose host PID has exited.
   * Falls back to 24h TTL for legacy entries with no PID.
   * Returns the number of swarms reconciled.
   */
  private reconcileOrphans(store: SwarmStore): number {
    let count = 0;
    const now = Date.now();

    for (const swarm of Object.values(store.swarms)) {
      if (swarm.status !== 'active' && swarm.status !== 'initializing') continue;

      const isOrphan = swarm.pid
        ? !this.isPidAlive(swarm.pid)
        : Number.isFinite(now - new Date(swarm.lastActivityAt).getTime()) &&
          now - new Date(swarm.lastActivityAt).getTime() > ORPHAN_TTL_MS;

      if (isOrphan) {
        swarm.status          = 'stopped';
        swarm.lastActivityAt  = new Date().toISOString();
        count++;
      }
    }

    return count;
  }

  private loadStore(): SwarmStore {
    let store: SwarmStore = { swarms: {}, version: '1.0.0' };
    try {
      if (existsSync(this.storePath())) {
        store = JSON.parse(readFileSync(this.storePath(), 'utf-8')) as SwarmStore;
      }
    } catch { /* return empty store */ }

    const reconciled = this.reconcileOrphans(store);
    if (reconciled > 0) {
      try { this.saveStore(store); } catch { /* best-effort */ }
    }

    return store;
  }

  private saveStore(store: SwarmStore): void {
    this.ensureDir();
    writeFileSync(this.storePath(), JSON.stringify(store, null, 2), 'utf-8');
  }

  private serializeState(state: SwarmState): SwarmRecord {
    return {
      swarmId:          state.swarmId,
      status:           state.status,
      config:           state.config,
      agents:           state.agents,
      tasks:            state.tasks.map(t => ({
        ...t,
        createdAt:   t.createdAt.toISOString(),
        startedAt:   t.startedAt?.toISOString(),
        completedAt: t.completedAt?.toISOString(),
      } as PersistedSwarmTask)),
      createdAt:        state.createdAt.toISOString(),
      lastActivityAt:   state.lastActivityAt.toISOString(),
      metrics:          state.metrics,
      pid:              process.pid,
    };
  }

  private deserializeRecord(record: SwarmRecord): SwarmState {
    return {
      swarmId:         record.swarmId,
      status:          record.status,
      config:          record.config,
      agents:          record.agents,
      tasks:           record.tasks.map(t => ({
        ...t,
        createdAt:   new Date(t.createdAt),
        startedAt:   t.startedAt   ? new Date(t.startedAt)   : undefined,
        completedAt: t.completedAt ? new Date(t.completedAt) : undefined,
      })),
      createdAt:       new Date(record.createdAt),
      lastActivityAt:  new Date(record.lastActivityAt),
      metrics:         record.metrics,
    };
  }

  private persistSwarm(state: SwarmState): void {
    const store = this.loadStore();
    store.swarms[state.swarmId] = this.serializeState(state);
    this.saveStore(store);
  }

  // --------------------------------------------------------------------------
  // init
  // --------------------------------------------------------------------------

  /**
   * Create a new swarm.
   *
   * Returns the initial SwarmState immediately (no agents spawned yet).
   * Call spawnAgent() to add agents, then executeTasks() to run work.
   */
  async init(options: SwarmInitOptions = {}): Promise<SwarmState> {
    const swarmId  = `swarm-${randomBytes(6).toString('hex')}`;
    const topology: SwarmTopology = options.topology ?? 'hierarchical-mesh';

    const config: SwarmConfig = {
      ...DEFAULT_CONFIG,
      topology,
      maxAgents: options.maxAgents ?? DEFAULT_CONFIG.maxAgents,
      ...options.config,
    };

    const emptyMetrics: SwarmMetrics = {
      agentCount:       0,
      tasksCompleted:   0,
      tasksFailed:      0,
      avgTaskDuration:  0,
      totalTokensUsed:  0,
      uptimeMs:         0,
    };

    const state: SwarmState = {
      swarmId,
      status:          'initializing',
      config,
      agents:          [],
      tasks:           [],
      createdAt:       new Date(),
      lastActivityAt:  new Date(),
      metrics:         emptyMetrics,
    };

    const bus      = createMessageBus();
    const topoMgr  = createTopologyManager(topology);
    const queen    = createQueenCoordinator(this.agentManager, bus);

    this.contexts.set(swarmId, { state, bus, topology: topoMgr, queen });

    state.status = 'active';
    this.persistSwarm(state);

    this.emit('swarm:created', { swarmId, topology, config });

    return this.snapshotState(state);
  }

  // --------------------------------------------------------------------------
  // shutdown
  // --------------------------------------------------------------------------

  /**
   * Stop a swarm.
   * With graceful=true (default), all agents are terminated first.
   */
  async shutdown(swarmId: string, graceful = true): Promise<void> {
    const ctx = this.contexts.get(swarmId);

    if (ctx) {
      ctx.state.status = 'stopped';

      if (graceful) {
        for (const agent of ctx.state.agents) {
          try { await this.agentManager.terminate(agent.id); } catch { /* best-effort */ }
        }
      }

      ctx.state.agents = [];
      this.contexts.delete(swarmId);
    }

    // Persist even if the context was already absent
    const store = this.loadStore();
    if (store.swarms[swarmId]) {
      store.swarms[swarmId].status         = 'stopped';
      store.swarms[swarmId].lastActivityAt = new Date().toISOString();
      this.saveStore(store);
    }

    this.emit('swarm:stopped', { swarmId });
  }

  // --------------------------------------------------------------------------
  // Agent management
  // --------------------------------------------------------------------------

  /**
   * Spawn an agent process and register it with the swarm.
   */
  async spawnAgent(
    swarmId: string,
    type:    AgentType,
    role:    SwarmAgentRole = 'worker',
  ): Promise<SwarmAgent> {
    const ctx = this.getContext(swarmId);

    if (ctx.state.agents.length >= ctx.state.config.maxAgents) {
      throw new Error(
        `Swarm ${swarmId} has reached max capacity (${ctx.state.config.maxAgents})`,
      );
    }

    const agentState = await this.agentManager.spawn(type);

    // Register with message bus
    ctx.bus.register(agentState.id);

    const swarmAgent: SwarmAgent = {
      id:          agentState.id,
      type,
      role,
      status:      'active',
      connections: [],
      taskCount:   0,
    };

    ctx.state.agents.push(swarmAgent);
    ctx.state.metrics.agentCount = ctx.state.agents.length;

    // Rebuild topology connections
    this.rebuildTopology(ctx);

    ctx.state.lastActivityAt = new Date();
    this.persistSwarm(ctx.state);

    this.emit('swarm:agentSpawned', { swarmId, agentId: agentState.id, type, role });

    return { ...swarmAgent };
  }

  /**
   * Terminate an agent and remove it from the swarm.
   */
  async terminateAgent(swarmId: string, agentId: string): Promise<void> {
    const ctx   = this.getContext(swarmId);
    const agent = ctx.state.agents.find(a => a.id === agentId);
    if (!agent) throw new Error(`Agent ${agentId} not found in swarm ${swarmId}`);

    await this.agentManager.terminate(agentId);
    ctx.bus.unregister(agentId);

    ctx.state.agents = ctx.state.agents.filter(a => a.id !== agentId);
    ctx.state.metrics.agentCount = ctx.state.agents.length;

    ctx.topology.removeAgent(agentId);
    this.rebuildTopologyConnections(ctx);

    ctx.state.lastActivityAt = new Date();
    this.persistSwarm(ctx.state);

    this.emit('swarm:agentTerminated', { swarmId, agentId });
  }

  /**
   * Scale agents of a given type to a TARGET count (not a delta).
   *
   *   scale(swarmId, 'coder', 3)  → swarm will have exactly 3 coder agents
   *   scale(swarmId, 'coder', 1)  → terminates 2, leaves 1
   */
  async scale(
    swarmId:     string,
    type:        AgentType,
    targetCount: number,
  ): Promise<void> {
    const ctx     = this.getContext(swarmId);
    const target  = Math.max(0, Math.floor(targetCount));
    const existing = ctx.state.agents.filter(a => a.type === type);
    const current  = existing.length;

    ctx.state.status = 'scaling';

    if (target > current) {
      for (let i = current; i < target; i++) {
        await this.spawnAgent(swarmId, type, 'worker');
      }
    } else if (target < current) {
      // Terminate oldest agents first (lowest array index = spawned first)
      const toRemove = existing.slice(0, current - target);
      for (const agent of toRemove) {
        await this.terminateAgent(swarmId, agent.id);
      }
    }

    ctx.state.status         = 'active';
    ctx.state.lastActivityAt = new Date();
    this.persistSwarm(ctx.state);
  }

  // --------------------------------------------------------------------------
  // Task execution
  // --------------------------------------------------------------------------

  /**
   * Run a single task on the swarm.
   * Convenience wrapper around executeTasks().
   */
  async executeTask(
    swarmId:     string,
    description: string,
    agentType?:  AgentType,
    options:     ExecuteTasksOptions = {},
  ): Promise<SwarmTaskResult> {
    const task: SwarmTask = {
      id:           `task-${randomBytes(4).toString('hex')}`,
      description,
      agentType,
      priority:     'medium',
      dependencies: [],
      status:       'pending',
      createdAt:    new Date(),
    };

    const results = await this.executeTasks(swarmId, [task], options);
    return results[0];
  }

  /**
   * Run multiple tasks concurrently on the swarm.
   *
   * Tasks are dependency-sorted before dispatch.
   * All tasks within the same dependency level run in parallel.
   */
  async executeTasks(
    swarmId: string,
    tasks:   SwarmTask[],
    options: ExecuteTasksOptions = {},
  ): Promise<SwarmTaskResult[]> {
    const ctx = this.getContext(swarmId);

    if (ctx.state.agents.length === 0) {
      throw new Error(
        `Swarm ${swarmId} has no agents. Call spawnAgent() first.`,
      );
    }

    // Register tasks in state
    ctx.state.tasks.push(...tasks);

    const results = await ctx.queen.executeConcurrently(
      tasks,
      ctx.state.agents,
      options,
    );

    // Update aggregate metrics
    const completed  = results.filter(r => r.status === 'completed').length;
    const failed     = results.filter(r => r.status === 'failed').length;
    const durations  = results.map(r => r.duration);

    ctx.state.metrics.tasksCompleted += completed;
    ctx.state.metrics.tasksFailed    += failed;

    if (durations.length > 0) {
      const batchAvg = durations.reduce((s, d) => s + d, 0) / durations.length;
      ctx.state.metrics.avgTaskDuration =
        ctx.state.metrics.tasksCompleted > completed
          ? (ctx.state.metrics.avgTaskDuration + batchAvg) / 2
          : batchAvg;
    }

    ctx.state.lastActivityAt = new Date();
    this.persistSwarm(ctx.state);

    this.emit('swarm:tasksComplete', { swarmId, completed, failed });

    return results;
  }

  // --------------------------------------------------------------------------
  // Consensus
  // --------------------------------------------------------------------------

  /**
   * Reach consensus among all agents in a swarm using the configured
   * (or explicitly passed) algorithm.
   */
  async reachConsensus(
    swarmId:    string,
    proposal:   ConsensusProposal,
    algorithm?: ConsensusAlgorithm,
  ): Promise<ConsensusResult> {
    const ctx      = this.getContext(swarmId);
    const algo     = algorithm ?? ctx.state.config.consensusAlgorithm;
    const agentIds = ctx.state.agents.map(a => a.id);

    switch (algo) {
      case 'raft':
        return createRaftConsensus().reach(proposal, agentIds);
      case 'gossip':
        return createGossipConsensus().reach(proposal, agentIds);
      case 'none':
        return {
          proposalId: proposal.proposalId,
          reached:    true,
          decision:   proposal.payload,
          votes:      [],
          algorithm:  'none',
        };
      case 'majority':
      default:
        return createMajorityConsensus().reach(proposal, agentIds);
    }
  }

  // --------------------------------------------------------------------------
  // Query
  // --------------------------------------------------------------------------

  /** Get the live state of a swarm (falls back to persisted record). */
  getStatus(swarmId: string): SwarmState | undefined {
    const ctx = this.contexts.get(swarmId);
    if (ctx) {
      ctx.state.metrics.uptimeMs = Date.now() - ctx.state.createdAt.getTime();
      return this.snapshotState(ctx.state);
    }

    const store  = this.loadStore();
    const record = store.swarms[swarmId];
    return record ? this.deserializeRecord(record) : undefined;
  }

  /** List all swarms (active + persisted). */
  listSwarms(): Array<{
    swarmId:    string;
    status:     SwarmStatus;
    agentCount: number;
    createdAt:  string;
  }> {
    const store = this.loadStore();
    return Object.values(store.swarms).map(s => ({
      swarmId:    s.swarmId,
      status:     s.status,
      agentCount: s.agents.length,
      createdAt:  s.createdAt,
    }));
  }

  /** Get metrics for an active swarm. */
  getMetrics(swarmId: string): SwarmMetrics | undefined {
    const ctx = this.contexts.get(swarmId);
    if (!ctx) return undefined;
    ctx.state.metrics.uptimeMs = Date.now() - ctx.state.createdAt.getTime();
    return { ...ctx.state.metrics };
  }

  /** Get message bus stats for an active swarm. */
  getMessageBusStats(swarmId: string) {
    return this.contexts.get(swarmId)?.bus.getStats();
  }

  // --------------------------------------------------------------------------
  // Topology helpers
  // --------------------------------------------------------------------------

  private rebuildTopology(ctx: SwarmContext): void {
    const graph = ctx.topology.createTopology(ctx.state.agents);
    for (const agent of ctx.state.agents) {
      agent.connections = graph.edges.get(agent.id) ?? [];
    }
  }

  private rebuildTopologyConnections(ctx: SwarmContext): void {
    ctx.topology.rebalance();
    const graph = ctx.topology.getGraph();
    for (const agent of ctx.state.agents) {
      agent.connections = graph.edges.get(agent.id) ?? [];
    }
  }

  // --------------------------------------------------------------------------
  // Internal helpers
  // --------------------------------------------------------------------------

  private getContext(swarmId: string): SwarmContext {
    const ctx = this.contexts.get(swarmId);
    if (!ctx) {
      throw new Error(`Swarm not found or not active in this process: ${swarmId}`);
    }
    return ctx;
  }

  /** Return a deep copy of a SwarmState so mutations don't affect internals. */
  private snapshotState(state: SwarmState): SwarmState {
    return {
      ...state,
      agents: state.agents.map(a => ({ ...a, connections: [...a.connections] })),
      tasks:  state.tasks.map(t => ({ ...t })),
      metrics: { ...state.metrics },
    };
  }
}

export function createSwarmCoordinator(agentManager?: AgentManager): SwarmCoordinator {
  return new SwarmCoordinator(agentManager);
}
