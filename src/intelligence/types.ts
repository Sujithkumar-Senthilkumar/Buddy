/**
 * Buddy Intelligence — Types (Phase 8)
 *
 * All shared types for the SONA self-learning system:
 *   Trajectory + TrajectoryStep  — what every agent does, step by step
 *   Pattern                      — what was learned from successful trajectories
 *   ReasoningChain               — reusable reasoning sequences
 *   MoEExpert / MoERoute         — Mixture of Experts routing
 *   SONAState / SONAStats        — runtime state and metrics
 */

import type { AgentType } from '../agents/types.js';

export type { AgentType };

// ============================================================================
// Trajectory
// ============================================================================

export type TrajectoryVerdict = 'success' | 'failure' | 'partial';

export interface TrajectoryStep {
  id: string;
  action: string;           // what the agent did
  observation?: string;     // what happened as a result
  reward?: number;          // -1 to 1 (negative = bad, positive = good)
  timestamp: Date;
  metadata?: Record<string, unknown>;
}

export interface TrajectoryMetrics {
  totalSteps: number;
  duration: number;         // ms
  avgStepDuration: number;  // ms
  tokensUsed?: number;
  learningTriggered: boolean;
}

export interface Trajectory {
  id: string;
  sessionId: string;
  agentId: string;
  agentType: AgentType;
  startedAt: Date;
  endedAt?: Date;
  steps: TrajectoryStep[];
  context: Record<string, unknown>;
  verdict?: TrajectoryVerdict;
  metrics?: TrajectoryMetrics;
}

// ============================================================================
// Pattern
// ============================================================================

export interface Pattern {
  id: string;
  embedding: number[];      // 384-dim vector from EmbeddingService
  content: string;          // human-readable action sequence
  category: string;         // inferred from trajectory context (e.g. 'auth', 'testing')
  agentType: AgentType;
  confidence: number;       // 0-1
  usageCount: number;
  successRate: number;      // 0-1
  createdAt: Date;
  lastUsed: Date;
}

export interface PatternSearchResult {
  pattern: Pattern;
  similarity: number;       // 0-1 cosine similarity
}

// ============================================================================
// Reasoning Chain
// ============================================================================

export interface ReasoningChain {
  id: string;
  problem: string;           // what problem this chain addresses
  steps: string[];           // ordered reasoning steps
  conclusion: string;        // final outcome or recommendation
  embedding: number[];       // vector of the problem statement
  confidence: number;        // 0-1
  usageCount: number;
  createdAt: Date;
  lastUsed: Date;
}

// ============================================================================
// Mixture of Experts (MoE)
// ============================================================================

/**
 * Model tier for cost/capability routing — Copilot analogue of Ruflo's Haiku/Sonnet/Opus.
 *
 * Tier 1 (fast)      — quick tasks: gpt-4o-mini, gemini-flash
 * Tier 2 (standard)  — normal coding: gpt-4o, claude-sonnet
 * Tier 3 (reasoning) — complex tasks: o3, o4-mini, claude-opus
 */
export type ModelTier = 'fast' | 'standard' | 'reasoning';

export interface MoEExpert {
  name: string;
  agentType: AgentType;
  modelTier: ModelTier;
  /** Copilot model family hint passed to vscode.lm (Phase 14) */
  modelFamily: string;
  /** Task types this expert specialises in */
  specialization: string[];
  avgSuccessRate: number;
  avgLatencyMs: number;
  /** Total tasks routed to this expert */
  totalTasks: number;
}

export interface MoERoute {
  expert: MoEExpert;
  confidence: number;
  reason: string;
}

// ============================================================================
// SONA State (persisted to disk)
// ============================================================================

export interface SONAState {
  version: string;
  enabled: boolean;
  learnCycles: number;
  loraAdaptations: number;
  /** Serialised patterns (embedding stored as number[]) */
  patterns: SerializedPattern[];
  /** Serialised reasoning chains */
  reasoningChains: SerializedReasoningChain[];
  updatedAt: string;  // ISO string
}

export interface SerializedPattern extends Omit<Pattern, 'createdAt' | 'lastUsed'> {
  createdAt: string;
  lastUsed: string;
}

export interface SerializedReasoningChain
  extends Omit<ReasoningChain, 'createdAt' | 'lastUsed'> {
  createdAt: string;
  lastUsed: string;
}

// ============================================================================
// Stats
// ============================================================================

export interface SONAStats {
  enabled: boolean;
  trajectories: {
    total: number;
    active: number;
    completed: number;
    abandoned: number;
  };
  patterns: {
    total: number;
    byAgentType: Partial<Record<AgentType, number>>;
    avgConfidence: number;
  };
  reasoningChains: {
    total: number;
  };
  learnCycles: number;
  loraAdaptations: number;
  uptime: number;  // ms since SONAManager was created
}
