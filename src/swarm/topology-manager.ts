/**
 * Buddy Swarm — Topology Manager
 *
 * Builds and maintains the connection graph between agents for each
 * supported topology type.
 *
 * Topologies:
 *
 *   hierarchical     — queen ↔ all workers; workers only talk to queen
 *   mesh             — every agent ↔ every other agent (full mesh)
 *   collective       — alias for mesh with no designated queen
 *   adaptive         — hierarchical-mesh (queen + worker mesh); switches
 *                      label only — runtime adaptation is Phase 8 (SONA)
 *   hierarchical-mesh — queen at top; workers in full mesh among themselves
 *
 * The graph is rebuilt via rebalance() whenever agents join or leave.
 */

import type { SwarmAgent, SwarmTopology, TopologyGraph } from './types.js';

// ============================================================================
// TopologyManager
// ============================================================================

export class TopologyManager {
  private graph: TopologyGraph = { nodes: [], edges: new Map() };
  private readonly topology: SwarmTopology;

  constructor(topology: SwarmTopology) {
    this.topology = topology;
  }

  // --------------------------------------------------------------------------
  // Build
  // --------------------------------------------------------------------------

  /**
   * Create the full connection graph from a list of agents.
   * Replaces any existing graph.
   */
  createTopology(agents: SwarmAgent[]): TopologyGraph {
    const nodes  = agents.map(a => a.id);
    const edges  = new Map<string, string[]>(nodes.map(id => [id, []]));

    switch (this.topology) {
      case 'hierarchical':
        this.buildHierarchical(agents, edges);
        break;
      case 'mesh':
      case 'collective':
        this.buildFullMesh(nodes, edges);
        break;
      case 'adaptive':
      case 'hierarchical-mesh':
        this.buildHierarchicalMesh(agents, edges);
        break;
    }

    this.graph = { nodes, edges };
    return this.getGraph();
  }

  // --------------------------------------------------------------------------
  // Topology builders
  // --------------------------------------------------------------------------

  /** Queen ↔ each worker. Workers are not connected to each other. */
  private buildHierarchical(
    agents: SwarmAgent[],
    edges: Map<string, string[]>,
  ): void {
    const queen = agents.find(a => a.role === 'queen');
    if (!queen) return;

    for (const agent of agents) {
      if (agent.id === queen.id) continue;
      edges.get(queen.id)!.push(agent.id);
      edges.get(agent.id)!.push(queen.id);
    }
  }

  /** Every agent connected to every other agent. */
  private buildFullMesh(nodes: string[], edges: Map<string, string[]>): void {
    for (const id of nodes) {
      edges.set(id, nodes.filter(n => n !== id));
    }
  }

  /**
   * Queen connects to all workers.
   * Workers connect to the queen AND to each other (full mesh among workers).
   */
  private buildHierarchicalMesh(
    agents: SwarmAgent[],
    edges: Map<string, string[]>,
  ): void {
    const queen   = agents.find(a => a.role === 'queen');
    const workers = agents.filter(a => a.role !== 'queen');

    if (!queen) {
      // No queen — fall back to full mesh
      this.buildFullMesh(agents.map(a => a.id), edges);
      return;
    }

    // Queen → all workers
    edges.set(queen.id, workers.map(w => w.id));

    // Workers → queen + peer workers
    for (const worker of workers) {
      const peers = workers.filter(w => w.id !== worker.id).map(w => w.id);
      edges.set(worker.id, [queen.id, ...peers]);
    }
  }

  // --------------------------------------------------------------------------
  // Incremental updates
  // --------------------------------------------------------------------------

  /** Add a new agent and rebalance connections. */
  addAgent(agent: SwarmAgent): void {
    this.graph.nodes.push(agent.id);
    this.graph.edges.set(agent.id, []);
    this.rebalance();
  }

  /** Remove an agent and rebalance connections. */
  removeAgent(agentId: string): void {
    this.graph.nodes = this.graph.nodes.filter(n => n !== agentId);
    this.graph.edges.delete(agentId);

    for (const connections of this.graph.edges.values()) {
      const idx = connections.indexOf(agentId);
      if (idx >= 0) connections.splice(idx, 1);
    }

    this.rebalance();
  }

  /**
   * Rebuild all edges based on current nodes and topology.
   * Called automatically by addAgent / removeAgent.
   */
  rebalance(): void {
    const nodes = this.graph.nodes;
    if (nodes.length === 0) return;

    // Reset all edges
    for (const id of nodes) this.graph.edges.set(id, []);

    switch (this.topology) {
      case 'hierarchical': {
        const [first, ...rest] = nodes;
        if (!first) break;
        for (const id of rest) {
          this.graph.edges.get(first)!.push(id);
          this.graph.edges.get(id)!.push(first);
        }
        break;
      }

      case 'mesh':
      case 'collective': {
        for (const id of nodes) {
          this.graph.edges.set(id, nodes.filter(n => n !== id));
        }
        break;
      }

      case 'adaptive':
      case 'hierarchical-mesh': {
        const [queenId, ...workerIds] = nodes;
        if (!queenId) break;

        this.graph.edges.set(queenId, [...workerIds]);

        for (const workerId of workerIds) {
          const peers = workerIds.filter(id => id !== workerId);
          this.graph.edges.set(workerId, [queenId, ...peers]);
        }
        break;
      }
    }
  }

  // --------------------------------------------------------------------------
  // Query
  // --------------------------------------------------------------------------

  /** Returns a defensive copy of the current graph. */
  getGraph(): TopologyGraph {
    return {
      nodes: [...this.graph.nodes],
      edges: new Map(
        [...this.graph.edges].map(([k, v]) => [k, [...v]]),
      ),
    };
  }

  getConnections(agentId: string): string[] {
    return [...(this.graph.edges.get(agentId) ?? [])];
  }

  /**
   * Maximum depth of the topology tree.
   *  - mesh / collective  → 1 (flat)
   *  - hierarchical-*     → 2 (queen at 0, workers at 1)
   */
  getDepth(): number {
    if (this.topology === 'mesh' || this.topology === 'collective') return 1;
    return 2;
  }

  /** Maximum number of connections any single agent has. */
  getFanout(): number {
    let max = 0;
    for (const connections of this.graph.edges.values()) {
      if (connections.length > max) max = connections.length;
    }
    return max;
  }

  getTopology(): SwarmTopology {
    return this.topology;
  }
}

export function createTopologyManager(topology: SwarmTopology): TopologyManager {
  return new TopologyManager(topology);
}
