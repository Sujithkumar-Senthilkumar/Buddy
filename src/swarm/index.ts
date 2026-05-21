/**
 * Buddy Swarm — Public Index
 *
 * Exports a lazy singleton SwarmCoordinator used by:
 *   - src/tools/swarm-tools.ts  (MCP swarm/* tools)
 *   - src/router/router.ts      (Phase 3 routes complex tasks here)
 *
 * The singleton is created on first call to getSwarmCoordinator().
 * For custom configuration (e.g. injecting a test AgentManager), call
 * initSwarmCoordinator() before the first getSwarmCoordinator() call.
 */

import {
  SwarmCoordinator,
  createSwarmCoordinator,
} from './swarm-coordinator.js';
import type { AgentManager } from '../agents/agent-manager.js';

// ============================================================================
// Singleton
// ============================================================================

let _instance: SwarmCoordinator | null = null;

/**
 * Initialise the singleton with a custom SwarmCoordinator.
 * Must be called before getSwarmCoordinator() if non-default config is needed.
 * Throws if the singleton is already initialised.
 */
export function initSwarmCoordinator(
  coordinator: SwarmCoordinator,
): SwarmCoordinator {
  if (_instance) throw new Error('SwarmCoordinator already initialised');
  _instance = coordinator;
  return _instance;
}

/**
 * Return the singleton SwarmCoordinator, creating one with defaults if needed.
 */
export function getSwarmCoordinator(): SwarmCoordinator {
  if (!_instance) _instance = createSwarmCoordinator();
  return _instance;
}

/**
 * Reset the singleton (testing only).
 */
export function resetSwarmCoordinator(): void {
  _instance = null;
}

/**
 * Create a SwarmCoordinator with a specific AgentManager (testing / DI).
 */
export function createSwarmCoordinatorWith(
  agentManager: AgentManager,
): SwarmCoordinator {
  return createSwarmCoordinator(agentManager);
}

// ============================================================================
// Re-exports for downstream consumers
// ============================================================================

export { SwarmCoordinator, createSwarmCoordinator } from './swarm-coordinator.js';
export { MessageBus, createMessageBus }             from './message-bus.js';
export { TopologyManager, createTopologyManager }   from './topology-manager.js';
export { QueenCoordinator, createQueenCoordinator } from './queen-coordinator.js';

export { MajorityConsensus, createMajorityConsensus } from './consensus/majority.js';
export { RaftConsensus, createRaftConsensus }          from './consensus/raft.js';
export { GossipConsensus, createGossipConsensus }      from './consensus/gossip.js';

export type * from './types.js';
