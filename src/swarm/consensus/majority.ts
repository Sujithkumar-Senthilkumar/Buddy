/**
 * Buddy Swarm — Majority Consensus
 *
 * Simple majority vote: proposal passes if > 50% of agents approve.
 *
 * voteFn is optional. When omitted (Phase 5), agents always approve —
 * a stub until Phase 11 (Providers) wires real LLM-based voting.
 */

import type {
  ConsensusProposal,
  ConsensusResult,
  ConsensusVote,
} from '../types.js';

export class MajorityConsensus {
  /**
   * Collect votes from all agents and check for majority approval.
   *
   * @param proposal  The proposal to vote on
   * @param agentIds  IDs of agents that will vote
   * @param voteFn    Optional async function to get each agent's vote.
   *                  If omitted, all agents approve (Phase 5 stub).
   */
  async reach(
    proposal: ConsensusProposal,
    agentIds: string[],
    voteFn?: (
      agentId: string,
      proposal: ConsensusProposal,
    ) => Promise<ConsensusVote>,
  ): Promise<ConsensusResult> {
    if (agentIds.length === 0) {
      return {
        proposalId: proposal.proposalId,
        reached:    false,
        decision:   null,
        votes:      [],
        algorithm:  'majority',
      };
    }

    const votes: ConsensusVote[] = [];

    for (const agentId of agentIds) {
      const vote = voteFn
        ? await voteFn(agentId, proposal)
        // Stub: approve by default until Phase 11
        : { agentId, decision: 'approve' as const };
      votes.push(vote);
    }

    const approvals = votes.filter(v => v.decision === 'approve').length;
    const reached   = approvals > votes.length / 2;

    return {
      proposalId: proposal.proposalId,
      reached,
      decision:  reached ? proposal.payload : null,
      votes,
      algorithm: 'majority',
    };
  }
}

export function createMajorityConsensus(): MajorityConsensus {
  return new MajorityConsensus();
}
