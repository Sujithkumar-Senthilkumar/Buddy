/**
 * Buddy Swarm — Gossip Consensus
 *
 * Gossip-based eventual consistency.
 *
 * How it works:
 *   1. One agent is seeded with the proposed value (version = 1).
 *   2. Each round, every agent picks `fanout` random peers and adopts
 *      the peer's state if the peer has a higher version number.
 *   3. Rounds run until all agents converge to the same value or
 *      maxRounds is reached.
 *
 * Good for: distributing configuration / decisions where immediate
 * consistency is not critical and eventual convergence is acceptable.
 *
 * voteFn is optional; when omitted (Phase 5), votes are derived from
 * whether the agent's state converged to the proposed value.
 */

import type {
  ConsensusProposal,
  ConsensusResult,
  ConsensusVote,
} from '../types.js';

// ============================================================================
// Internal per-agent gossip state
// ============================================================================

interface GossipAgentState {
  agentId:   string;
  value:     unknown;
  version:   number;
  updatedAt: Date;
}

// ============================================================================
// GossipConsensus
// ============================================================================

export class GossipConsensus {
  private readonly states = new Map<string, GossipAgentState>();
  private rounds  = 0;

  /**
   * @param fanout  Number of peers each agent gossips to per round (default 2).
   *                Lower = slower convergence; higher = faster but more messages.
   */
  constructor(private readonly fanout = 2) {}

  // --------------------------------------------------------------------------
  // Gossip rounds
  // --------------------------------------------------------------------------

  private runRound(agentIds: string[], proposedValue: unknown): void {
    this.rounds++;

    // Shuffle for random peer selection
    const shuffled = [...agentIds].sort(() => Math.random() - 0.5);

    for (const agentId of shuffled) {
      const state = this.states.get(agentId);

      // If agent hasn't been seeded yet, give it the proposed value
      if (!state || state.version < 1) {
        this.states.set(agentId, {
          agentId,
          value:     proposedValue,
          version:   1,
          updatedAt: new Date(),
        });
        continue;
      }

      // Pick random peers and adopt the highest-version state
      const peers = shuffled
        .filter(id => id !== agentId)
        .slice(0, this.fanout);

      for (const peerId of peers) {
        const peerState = this.states.get(peerId);
        if (peerState && peerState.version > state.version) {
          this.states.set(agentId, { ...peerState, agentId });
          break; // adopted a newer state — no need to check more peers
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // Convergence check
  // --------------------------------------------------------------------------

  hasConverged(agentIds: string[]): boolean {
    if (agentIds.length === 0) return true;

    const values = agentIds.map(id => {
      const s = this.states.get(id);
      return s ? JSON.stringify(s.value) : null;
    });

    const first = values[0];
    return values.every(v => v !== null && v === first);
  }

  // --------------------------------------------------------------------------
  // Propagate
  // --------------------------------------------------------------------------

  /**
   * Propagate `value` across all agents until convergence or maxRounds.
   * Returns true if all agents converged.
   */
  async propagate(
    value:     unknown,
    agentIds:  string[],
    maxRounds  = 10,
  ): Promise<boolean> {
    if (agentIds.length === 0) return true;

    // Seed the first agent
    this.states.set(agentIds[0], {
      agentId:   agentIds[0],
      value,
      version:   1,
      updatedAt: new Date(),
    });

    for (let i = 0; i < maxRounds; i++) {
      this.runRound(agentIds, value);
      if (this.hasConverged(agentIds)) return true;
    }

    return this.hasConverged(agentIds);
  }

  // --------------------------------------------------------------------------
  // Reach consensus
  // --------------------------------------------------------------------------

  async reach(
    proposal: ConsensusProposal,
    agentIds: string[],
    voteFn?: (
      agentId: string,
      proposal: ConsensusProposal,
    ) => Promise<ConsensusVote>,
  ): Promise<ConsensusResult> {
    const converged = await this.propagate(proposal.payload, agentIds);
    const votes: ConsensusVote[] = [];

    for (const agentId of agentIds) {
      const vote = voteFn
        ? await voteFn(agentId, proposal)
        : (() => {
            const state = this.states.get(agentId);
            const matches =
              state !== undefined &&
              JSON.stringify(state.value) === JSON.stringify(proposal.payload);
            return {
              agentId,
              decision: matches ? 'approve' as const : 'reject' as const,
              reason:   `gossip-round-${this.rounds}`,
            };
          })();
      votes.push(vote);
    }

    return {
      proposalId: proposal.proposalId,
      reached:    converged,
      decision:   converged ? proposal.payload : null,
      votes,
      algorithm:  'gossip',
    };
  }

  // --------------------------------------------------------------------------
  // Introspection
  // --------------------------------------------------------------------------

  getRounds(): number { return this.rounds; }

  getAgentState(agentId: string): GossipAgentState | undefined {
    return this.states.get(agentId);
  }

  reset(): void {
    this.states.clear();
    this.rounds = 0;
  }
}

export function createGossipConsensus(fanout?: number): GossipConsensus {
  return new GossipConsensus(fanout);
}
