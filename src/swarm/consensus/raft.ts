/**
 * Buddy Swarm — Raft Consensus
 *
 * Simplified Raft-inspired leader-based consensus for intra-swarm
 * decision making.
 *
 * Phases:
 *   1. Leader election  — deterministic (highest lexicographic agent ID wins)
 *   2. Log append       — leader appends entry to its log
 *   3. Quorum commit    — entry is committed if ⌊n/2⌋ + 1 agents are alive
 *
 * Note: This is single-process Raft — no network transport.
 * Full distributed Raft with network lives in Phase 13 (Federation).
 *
 * voteFn is optional; when omitted (Phase 5) votes are derived from
 * the leader and log-committed state as a stub.
 */

import type {
  ConsensusProposal,
  ConsensusResult,
  ConsensusVote,
} from '../types.js';

// ============================================================================
// Internal log entry
// ============================================================================

interface RaftLogEntry {
  term:      number;
  index:     number;
  entry:     unknown;
  committed: boolean;
}

// ============================================================================
// RaftConsensus
// ============================================================================

export class RaftConsensus {
  private currentTerm = 0;
  private leader:       string | null = null;
  private readonly log: RaftLogEntry[] = [];

  // --------------------------------------------------------------------------
  // Leader election
  // --------------------------------------------------------------------------

  /**
   * Elect a leader deterministically.
   * The agent with the lexicographically highest ID wins the term.
   */
  electLeader(agentIds: string[]): string {
    if (agentIds.length === 0) {
      throw new Error('RaftConsensus: no agents available for election');
    }
    this.currentTerm++;
    this.leader = [...agentIds].sort().at(-1)!;
    return this.leader;
  }

  // --------------------------------------------------------------------------
  // Log management
  // --------------------------------------------------------------------------

  /** Append an entry to the leader's log. */
  appendEntry(entry: unknown): RaftLogEntry {
    const logEntry: RaftLogEntry = {
      term:      this.currentTerm,
      index:     this.log.length,
      entry,
      committed: false,
    };
    this.log.push(logEntry);
    return logEntry;
  }

  /**
   * Commit all uncommitted entries when quorum (⌊n/2⌋ + 1) is satisfied.
   * In single-process Raft this is always true when a leader exists and
   * the agent count meets quorum.
   */
  commit(agentIds: string[]): boolean {
    const quorum      = Math.floor(agentIds.length / 2) + 1;
    const uncommitted = this.log.filter(e => !e.committed);

    if (uncommitted.length === 0) return true;

    if (this.leader && agentIds.length >= quorum) {
      for (const entry of uncommitted) entry.committed = true;
      return true;
    }

    return false;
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
    const votes: ConsensusVote[] = [];

    const leader    = this.electLeader(agentIds);
    this.appendEntry(proposal.payload);
    const committed = this.commit(agentIds);

    for (const agentId of agentIds) {
      const vote = voteFn
        ? await voteFn(agentId, proposal)
        : {
            agentId,
            decision: (agentId === leader || committed)
              ? 'approve' as const
              : 'reject' as const,
            reason: agentId === leader
              ? 'leader'
              : committed ? 'log-committed' : 'no-quorum',
          };
      votes.push(vote);
    }

    const approvals = votes.filter(v => v.decision === 'approve').length;
    const quorum    = Math.floor(agentIds.length / 2) + 1;
    const reached   = approvals >= quorum;

    return {
      proposalId: proposal.proposalId,
      reached,
      decision:  reached ? proposal.payload : null,
      votes,
      algorithm: 'raft',
    };
  }

  // --------------------------------------------------------------------------
  // Introspection
  // --------------------------------------------------------------------------

  getState(): { term: number; leader: string | null; logLength: number } {
    return {
      term:      this.currentTerm,
      leader:    this.leader,
      logLength: this.log.length,
    };
  }

  reset(): void {
    this.currentTerm = 0;
    this.leader      = null;
    this.log.length  = 0;
  }
}

export function createRaftConsensus(): RaftConsensus {
  return new RaftConsensus();
}
