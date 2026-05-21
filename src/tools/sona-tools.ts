/**
 * Buddy MCP Tools — SONA Tools
 *
 * Tool group 10: sona/trajectory/begin, sona/trajectory/step, sona/trajectory/context,
 *                sona/trajectory/end, sona/trajectory/list, sona/pattern/find,
 *                sona/lora/apply-micro, sona/force-learn, sona/stats, sona/enabled
 *
 * SONA (Self-Optimizing Neural Architecture) tracks agent trajectories,
 * learns from successful patterns, and gets smarter over time.
 *
 * Phase 2: file-based state at .buddy/intelligence/sona-state.json
 * Phase 8: wires to real agentdb npm package (HNSW + RL algorithms).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { MCPTool } from '../mcp/types.js';

// ============================================================================
// Storage
// ============================================================================

const SONA_DIR  = '.buddy/intelligence';
const STATE_FILE = 'sona-state.json';

export type AgentType =
  | 'coder' | 'tester' | 'reviewer' | 'architect'
  | 'security' | 'devops' | 'researcher' | 'docs'
  | 'frontend' | 'backend';

export type TrajectoryStatus = 'active' | 'completed' | 'abandoned';

export interface TrajectoryStep {
  stepId:    string;
  action:    string;
  result?:   unknown;
  reward?:   number;   // -1 to 1
  timestamp: string;
}

export interface Trajectory {
  id:        string;
  agentType: AgentType;
  status:    TrajectoryStatus;
  context:   Record<string, unknown>;
  steps:     TrajectoryStep[];
  totalReward: number;
  startedAt:   string;
  endedAt?:    string;
  learned:     boolean;
}

export interface SOPPattern {
  id:         string;
  content:    string;
  agentType:  AgentType;
  confidence: number;
  usageCount: number;
  createdAt:  string;
  lastUsedAt: string;
}

interface SONAState {
  enabled:       boolean;
  trajectories:  Record<string, Trajectory>;
  patterns:      Record<string, SOPPattern>;
  loraAdaptations: number;
  learnCycles:   number;
  version:       string;
}

function sonaDir():  string { return resolve(SONA_DIR); }
function sonaPath(): string { return join(sonaDir(), STATE_FILE); }

function ensureDir(): void {
  if (!existsSync(sonaDir())) mkdirSync(sonaDir(), { recursive: true });
}

function load(): SONAState {
  try {
    if (existsSync(sonaPath())) {
      return JSON.parse(readFileSync(sonaPath(), 'utf-8')) as SONAState;
    }
  } catch { /* fall through */ }
  return {
    enabled: true,
    trajectories: {},
    patterns: {},
    loraAdaptations: 0,
    learnCycles: 0,
    version: '1.0.0',
  };
}

function save(state: SONAState): void {
  ensureDir();
  writeFileSync(sonaPath(), JSON.stringify(state, null, 2), 'utf-8');
}

// ============================================================================
// Validation
// ============================================================================

const VALID_AGENT_TYPES: AgentType[] = [
  'coder', 'tester', 'reviewer', 'architect',
  'security', 'devops', 'researcher', 'docs',
  'frontend', 'backend',
];

function assertString(value: unknown, field: string, max = 4096): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > max)        throw new Error(`${field} exceeds max length ${max}`);
  return value;
}

function assertAgentType(value: unknown): AgentType {
  if (typeof value !== 'string' || !VALID_AGENT_TYPES.includes(value as AgentType)) {
    throw new Error(`agentType must be one of: ${VALID_AGENT_TYPES.join(', ')}`);
  }
  return value as AgentType;
}

/**
 * Phase 2 stub: keyword-based pattern similarity.
 * Phase 8 replaces with agentdb HNSW cosine similarity.
 */
function patternScore(pattern: SOPPattern, query: string): number {
  const q = query.toLowerCase().split(/\s+/).filter(Boolean);
  const c = pattern.content.toLowerCase();
  if (q.length === 0) return 0;
  return q.filter(w => c.includes(w)).length / q.length;
}

// ============================================================================
// Tools
// ============================================================================

export const sonaTools: MCPTool[] = [
  // --------------------------------------------------------------------------
  // sona/trajectory/begin
  // --------------------------------------------------------------------------
  {
    name: 'sona/trajectory/begin',
    description:
      'Begin recording a SONA trajectory for an agent. ' +
      'A trajectory tracks every action the agent takes, learns from success/failure. ' +
      'Returns a trajectoryId — pass to sona/trajectory/step for each action.',
    inputSchema: {
      type: 'object',
      properties: {
        agentType: { type: 'string', enum: VALID_AGENT_TYPES, description: 'Agent type' },
        context: {
          type: 'object',
          description: 'Initial context (task description, namespace, etc.)',
        },
      },
      required: ['agentType'],
    },
    handler: async (input) => {
      const inp       = input as Record<string, unknown>;
      const agentType = assertAgentType(inp.agentType);
      const context   = (inp.context as Record<string, unknown> | undefined) ?? {};

      const state = load();
      if (!state.enabled) {
        return { enabled: false, message: 'SONA is disabled. Enable with sona/enabled.' };
      }

      const id  = `traj-${randomBytes(6).toString('hex')}`;
      const now = new Date().toISOString();

      const traj: Trajectory = {
        id,
        agentType,
        status:      'active',
        context,
        steps:       [],
        totalReward: 0,
        startedAt:   now,
        learned:     false,
      };

      state.trajectories[id] = traj;
      save(state);

      return { trajectoryId: id, agentType, startedAt: now };
    },
    category: 'sona',
    tags: ['sona', 'trajectory'],
  },

  // --------------------------------------------------------------------------
  // sona/trajectory/step
  // --------------------------------------------------------------------------
  {
    name: 'sona/trajectory/step',
    description:
      'Record an action step in a SONA trajectory. ' +
      'Include a reward (-1 to 1) to teach SONA whether this action was beneficial.',
    inputSchema: {
      type: 'object',
      properties: {
        trajectoryId: { type: 'string', description: 'Trajectory ID from sona/trajectory/begin' },
        action: { type: 'string', maxLength: 4096, description: 'Description of the action taken' },
        result: { type: 'object', description: 'Result or output of the action' },
        reward: { type: 'number', minimum: -1, maximum: 1, description: 'Reward signal: 1 = great, 0 = neutral, -1 = bad' },
      },
      required: ['trajectoryId', 'action'],
    },
    handler: async (input) => {
      const inp          = input as Record<string, unknown>;
      const trajectoryId = assertString(inp.trajectoryId, 'trajectoryId', 64);
      const action       = assertString(inp.action, 'action', 4096);
      const reward       = typeof inp.reward === 'number'
        ? Math.max(-1, Math.min(1, inp.reward))
        : undefined;

      const state = load();
      const traj  = state.trajectories[trajectoryId];
      if (!traj)                     throw new Error(`Trajectory not found: ${trajectoryId}`);
      if (traj.status !== 'active')  throw new Error(`Trajectory is ${traj.status}, not active`);

      const step: TrajectoryStep = {
        stepId:    `step-${randomBytes(3).toString('hex')}`,
        action,
        result:    inp.result,
        reward,
        timestamp: new Date().toISOString(),
      };

      traj.steps.push(step);
      if (reward !== undefined) traj.totalReward += reward;
      save(state);

      return {
        trajectoryId,
        stepId:     step.stepId,
        stepNumber: traj.steps.length,
        reward,
        totalReward: traj.totalReward,
      };
    },
    category: 'sona',
    tags: ['sona', 'trajectory'],
  },

  // --------------------------------------------------------------------------
  // sona/trajectory/context
  // --------------------------------------------------------------------------
  {
    name: 'sona/trajectory/context',
    description: 'Add or update context on an active trajectory (e.g. user feedback, task update).',
    inputSchema: {
      type: 'object',
      properties: {
        trajectoryId: { type: 'string', description: 'Trajectory ID' },
        context: { type: 'object', description: 'Context fields to merge in' },
      },
      required: ['trajectoryId', 'context'],
    },
    handler: async (input) => {
      const inp          = input as Record<string, unknown>;
      const trajectoryId = assertString(inp.trajectoryId, 'trajectoryId', 64);
      const newCtx       = (inp.context as Record<string, unknown>) ?? {};

      const state = load();
      const traj  = state.trajectories[trajectoryId];
      if (!traj) throw new Error(`Trajectory not found: ${trajectoryId}`);

      traj.context = { ...traj.context, ...newCtx };
      save(state);

      return { trajectoryId, context: traj.context };
    },
    category: 'sona',
    tags: ['sona', 'trajectory'],
  },

  // --------------------------------------------------------------------------
  // sona/trajectory/end
  // --------------------------------------------------------------------------
  {
    name: 'sona/trajectory/end',
    description:
      'End a SONA trajectory and trigger the learning cycle. ' +
      'Successful trajectories (positive totalReward) are stored as patterns for future agents.',
    inputSchema: {
      type: 'object',
      properties: {
        trajectoryId: { type: 'string', description: 'Trajectory ID to end' },
        success: { type: 'boolean', description: 'Whether the overall task succeeded' },
        finalReward: { type: 'number', minimum: -1, maximum: 1, description: 'Final reward override' },
      },
      required: ['trajectoryId'],
    },
    handler: async (input) => {
      const inp          = input as Record<string, unknown>;
      const trajectoryId = assertString(inp.trajectoryId, 'trajectoryId', 64);
      const success      = inp.success !== false;

      const state = load();
      const traj  = state.trajectories[trajectoryId];
      if (!traj) throw new Error(`Trajectory not found: ${trajectoryId}`);

      const now       = new Date().toISOString();
      traj.status     = 'completed';
      traj.endedAt    = now;
      traj.learned    = true;

      if (typeof inp.finalReward === 'number') {
        traj.totalReward = Math.max(-1, Math.min(1, inp.finalReward));
      }

      // If successful, extract as a learnable pattern
      let patternId: string | null = null;
      if (success && traj.totalReward >= 0 && traj.steps.length > 0) {
        patternId = `pat-${randomBytes(6).toString('hex')}`;
        const summary = traj.steps.map(s => s.action).join(' → ');
        state.patterns[patternId] = {
          id:         patternId,
          content:    summary,
          agentType:  traj.agentType,
          confidence: Math.min(1, (traj.totalReward + 1) / 2),
          usageCount: 0,
          createdAt:  now,
          lastUsedAt: now,
        };
        state.learnCycles++;
      }

      save(state);

      return {
        trajectoryId,
        status:      'completed',
        success,
        totalReward: traj.totalReward,
        stepCount:   traj.steps.length,
        patternStored: patternId !== null,
        patternId,
        endedAt: now,
      };
    },
    category: 'sona',
    tags: ['sona', 'trajectory'],
  },

  // --------------------------------------------------------------------------
  // sona/trajectory/list
  // --------------------------------------------------------------------------
  {
    name: 'sona/trajectory/list',
    description: 'List recorded SONA trajectories with optional status filter.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['active', 'completed', 'abandoned'], description: 'Filter by status' },
        agentType: { type: 'string', enum: VALID_AGENT_TYPES, description: 'Filter by agent type' },
        limit: { type: 'number', minimum: 1, maximum: 100, description: 'Max results (default 20)' },
      },
    },
    handler: async (input) => {
      const inp   = input as Record<string, unknown>;
      const lim   = typeof inp.limit === 'number' ? Math.min(100, inp.limit) : 20;
      const state = load();
      let trajs   = Object.values(state.trajectories);

      if (inp.status)    trajs = trajs.filter(t => t.status    === inp.status);
      if (inp.agentType) trajs = trajs.filter(t => t.agentType === inp.agentType);

      trajs = trajs
        .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())
        .slice(0, lim);

      return {
        trajectories: trajs.map(t => ({
          id: t.id, agentType: t.agentType, status: t.status,
          stepCount: t.steps.length, totalReward: t.totalReward,
          startedAt: t.startedAt, endedAt: t.endedAt,
        })),
        total: trajs.length,
      };
    },
    category: 'sona',
    tags: ['sona', 'trajectory', 'list'],
  },

  // --------------------------------------------------------------------------
  // sona/pattern/find
  // --------------------------------------------------------------------------
  {
    name: 'sona/pattern/find',
    description:
      'Find similar learned patterns from SONA\'s knowledge base. ' +
      'Use this to get guidance from past successful trajectories before starting a task. ' +
      'Phase 8 upgrades to real HNSW vector search via agentdb.',
    inputSchema: {
      type: 'object',
      properties: {
        query:     { type: 'string', maxLength: 4096, description: 'What you are trying to do' },
        agentType: { type: 'string', enum: VALID_AGENT_TYPES, description: 'Filter by agent type (optional)' },
        topK:      { type: 'number', minimum: 1, maximum: 20, description: 'Max patterns to return (default 3)' },
        threshold: { type: 'number', minimum: 0, maximum: 1, description: 'Min confidence threshold (default 0.1)' },
      },
      required: ['query'],
    },
    handler: async (input) => {
      const inp       = input as Record<string, unknown>;
      const query     = assertString(inp.query, 'query', 4096);
      const topK      = typeof inp.topK      === 'number' ? Math.min(20, inp.topK)   : 3;
      const threshold = typeof inp.threshold === 'number' ? inp.threshold             : 0.1;

      const state = load();
      let patterns = Object.values(state.patterns);

      if (inp.agentType) patterns = patterns.filter(p => p.agentType === inp.agentType);

      const scored = patterns
        .map(p => ({ pattern: p, score: patternScore(p, query) * p.confidence }))
        .filter(r => r.score >= threshold)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);

      // Update usage counts
      const now = new Date().toISOString();
      for (const { pattern } of scored) {
        state.patterns[pattern.id].usageCount++;
        state.patterns[pattern.id].lastUsedAt = now;
      }
      if (scored.length > 0) save(state);

      return {
        patterns: scored.map(({ pattern, score }) => ({
          id:         pattern.id,
          content:    pattern.content,
          agentType:  pattern.agentType,
          confidence: pattern.confidence,
          similarity: Math.round(score * 1000) / 1000,
          usageCount: pattern.usageCount,
        })),
        total:    scored.length,
        query,
        searchNote: 'Phase 2: keyword matching. Phase 8 upgrades to HNSW via agentdb.',
      };
    },
    category: 'sona',
    tags: ['sona', 'pattern', 'search'],
  },

  // --------------------------------------------------------------------------
  // sona/lora/apply-micro
  // --------------------------------------------------------------------------
  {
    name: 'sona/lora/apply-micro',
    description:
      'Apply a micro-LoRA adaptation — adjust SONA\'s routing weights for a specific agent type. ' +
      'Phase 8 implements real LoRA fine-tuning via agentdb neural algorithms.',
    inputSchema: {
      type: 'object',
      properties: {
        agentType:   { type: 'string', enum: VALID_AGENT_TYPES },
        adaptationType: {
          type: 'string',
          enum: ['boost-reward', 'penalise-pattern', 'reset-weights'],
          description: 'Type of adaptation',
        },
        strength: {
          type: 'number',
          minimum: 0,
          maximum: 1,
          description: 'Adaptation strength 0–1 (default 0.1)',
        },
      },
      required: ['agentType', 'adaptationType'],
    },
    handler: async (input) => {
      const inp            = input as Record<string, unknown>;
      const agentType      = assertAgentType(inp.agentType);
      const adaptationType = assertString(inp.adaptationType, 'adaptationType', 64);
      const strength       = typeof inp.strength === 'number' ? inp.strength : 0.1;

      const state = load();
      state.loraAdaptations++;
      save(state);

      return {
        agentType,
        adaptationType,
        strength,
        applied:       true,
        adaptationId:  `lora-${randomBytes(4).toString('hex')}`,
        totalAdaptations: state.loraAdaptations,
        note: 'Phase 2: recorded. Phase 8 applies real LoRA weights via agentdb.',
      };
    },
    category: 'sona',
    tags: ['sona', 'lora'],
  },

  // --------------------------------------------------------------------------
  // sona/force-learn
  // --------------------------------------------------------------------------
  {
    name: 'sona/force-learn',
    description:
      'Force a SONA learning cycle immediately. ' +
      'Processes all completed trajectories and extracts new patterns.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    handler: async () => {
      const state  = load();
      const trajs  = Object.values(state.trajectories)
        .filter(t => t.status === 'completed' && !t.learned);

      let newPatterns = 0;
      const now       = new Date().toISOString();

      for (const traj of trajs) {
        if (traj.totalReward >= 0 && traj.steps.length > 0) {
          const patternId = `pat-${randomBytes(6).toString('hex')}`;
          const summary   = traj.steps.map(s => s.action).join(' → ');
          state.patterns[patternId] = {
            id: patternId, content: summary, agentType: traj.agentType,
            confidence: Math.min(1, (traj.totalReward + 1) / 2),
            usageCount: 0, createdAt: now, lastUsedAt: now,
          };
          newPatterns++;
        }
        traj.learned = true;
      }

      state.learnCycles++;
      save(state);

      return {
        processed:    trajs.length,
        newPatterns,
        learnCycles:  state.learnCycles,
        totalPatterns: Object.keys(state.patterns).length,
        ranAt: now,
      };
    },
    category: 'sona',
    tags: ['sona', 'learn'],
  },

  // --------------------------------------------------------------------------
  // sona/stats
  // --------------------------------------------------------------------------
  {
    name: 'sona/stats',
    description: 'Get SONA statistics — trajectories, patterns, learn cycles, and adaptation counts.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    handler: async () => {
      const state  = load();
      const trajs  = Object.values(state.trajectories);
      const pats   = Object.values(state.patterns);

      return {
        enabled:         state.enabled,
        trajectories: {
          total:     trajs.length,
          active:    trajs.filter(t => t.status === 'active').length,
          completed: trajs.filter(t => t.status === 'completed').length,
          abandoned: trajs.filter(t => t.status === 'abandoned').length,
        },
        patterns: {
          total:    pats.length,
          byType:   pats.reduce((acc, p) => {
            acc[p.agentType] = (acc[p.agentType] ?? 0) + 1;
            return acc;
          }, {} as Record<string, number>),
          avgConfidence: pats.length
            ? pats.reduce((s, p) => s + p.confidence, 0) / pats.length
            : 0,
        },
        learnCycles:      state.learnCycles,
        loraAdaptations:  state.loraAdaptations,
        version:          state.version,
        note: 'Phase 8 upgrades SONA to real agentdb RL algorithms + HNSW.',
      };
    },
    category: 'sona',
    tags: ['sona', 'stats'],
    cacheable: true,
    cacheTTL: 5_000,
  },

  // --------------------------------------------------------------------------
  // sona/enabled
  // --------------------------------------------------------------------------
  {
    name: 'sona/enabled',
    description: 'Enable or disable SONA self-learning. When disabled, trajectories are not recorded.',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean', description: 'true to enable, false to disable' },
      },
      required: ['enabled'],
    },
    handler: async (input) => {
      const inp     = input as Record<string, unknown>;
      const enabled = inp.enabled === true;

      const state   = load();
      const previous = state.enabled;
      state.enabled  = enabled;
      save(state);

      return { enabled, previous, changedAt: new Date().toISOString() };
    },
    category: 'sona',
    tags: ['sona', 'config'],
  },
];
