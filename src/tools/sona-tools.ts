/**
 * Buddy MCP Tools â€” SONA Tools (Phase 8 â€” wired to SONAManager)
 *
 * Tool group 10: sona/trajectory/begin, sona/trajectory/step, sona/trajectory/context,
 *                sona/trajectory/end, sona/trajectory/list, sona/pattern/find,
 *                sona/lora/apply-micro, sona/force-learn, sona/stats, sona/enabled
 *
 * Phase 8: all handlers delegate to the real SONAManager in src/intelligence/.
 *   TrajectoryTracker â€” in-memory step recording
 *   PatternLearner    â€” LanceDB + EmbeddingService vector search
 *   MoERouter         â€” UCB1 bandit expert routing
 *   ReasoningBank     â€” reasoning chain storage
 *   PersistentSONAState â€” disk checkpoint at .buddy/intelligence/sona-state.json
 */

import type { MCPTool } from '../mcp/types.js';
import { getSonaManager } from '../intelligence/index.js';

// ============================================================================
// Validation helpers (input boundary â€” keep these lean)
// ============================================================================

const VALID_AGENT_TYPES = [
  'coder', 'tester', 'reviewer', 'architect',
  'security', 'devops', 'researcher', 'docs',
  'frontend', 'backend',
] as const;

type AgentType = typeof VALID_AGENT_TYPES[number];

function assertString(value: unknown, field: string, max = 4096): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > max)        throw new Error(`${field} exceeds max length ${max}`);
  return value;
}

function assertAgentType(value: unknown): AgentType {
  if (typeof value !== 'string' || !(VALID_AGENT_TYPES as readonly string[]).includes(value)) {
    throw new Error(`agentType must be one of: ${VALID_AGENT_TYPES.join(', ')}`);
  }
  return value as AgentType;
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
      'A trajectory tracks every action the agent takes and learns from success/failure. ' +
      'Returns a trajectoryId â€” pass to sona/trajectory/step for each action.',
    inputSchema: {
      type: 'object',
      properties: {
        agentType: { type: 'string', enum: VALID_AGENT_TYPES, description: 'Agent type' },
        context:   { type: 'object', description: 'Initial context (task description, namespace, etc.)' },
      },
      required: ['agentType'],
    },
    handler: async (input) => {
      const inp       = input as Record<string, unknown>;
      const agentType = assertAgentType(inp.agentType);
      const context   = (inp.context as Record<string, unknown> | undefined) ?? {};

      const sona = getSonaManager();
      if (!sona.isEnabled()) {
        return { enabled: false, message: 'SONA is disabled. Enable with sona/enabled.' };
      }

      const agentId      = `agent-${Date.now().toString(36)}`;
      const trajectoryId = sona.beginTrajectory(agentId, agentType, context);

      return { trajectoryId, agentType, startedAt: new Date().toISOString() };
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
        action:  { type: 'string', maxLength: 4096, description: 'Description of the action taken' },
        result:  { type: 'object', description: 'Result or output of the action' },
        reward:  { type: 'number', minimum: -1, maximum: 1, description: 'Reward signal: 1 = great, 0 = neutral, -1 = bad' },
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

      const sona = getSonaManager();
      const step = sona.recordStep(trajectoryId, action, {
        reward,
        metadata: inp.result ? { result: inp.result } : undefined,
      });

      if (!step) throw new Error(`Trajectory not found or inactive: ${trajectoryId}`);

      const traj = sona.getTrajectory(trajectoryId);
      const totalReward = traj?.steps
        .reduce((s, st) => s + (st.reward ?? 0), 0) ?? 0;

      return {
        trajectoryId,
        stepId:      step.id,
        stepNumber:  traj?.steps.length ?? 1,
        reward,
        totalReward,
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
        context:      { type: 'object', description: 'Context fields to merge in' },
      },
      required: ['trajectoryId', 'context'],
    },
    handler: async (input) => {
      const inp          = input as Record<string, unknown>;
      const trajectoryId = assertString(inp.trajectoryId, 'trajectoryId', 64);
      const newCtx       = (inp.context as Record<string, unknown>) ?? {};

      const sona = getSonaManager();
      sona.addContext(trajectoryId, newCtx);

      const traj = sona.getTrajectory(trajectoryId);
      if (!traj) throw new Error(`Trajectory not found: ${trajectoryId}`);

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
      'Successful trajectories are embedded as patterns for future agents via LanceDB.',
    inputSchema: {
      type: 'object',
      properties: {
        trajectoryId: { type: 'string', description: 'Trajectory ID to end' },
        success:      { type: 'boolean', description: 'Whether the overall task succeeded' },
      },
      required: ['trajectoryId'],
    },
    handler: async (input) => {
      const inp          = input as Record<string, unknown>;
      const trajectoryId = assertString(inp.trajectoryId, 'trajectoryId', 64);
      const success      = inp.success !== false;
      const verdict      = success ? 'success' : 'failure';

      const sona = getSonaManager();
      const traj = await sona.endTrajectory(trajectoryId, verdict as 'success' | 'failure' | 'partial');
      if (!traj) throw new Error(`Trajectory not found: ${trajectoryId}`);

      const totalReward = traj.steps.reduce((s, st) => s + (st.reward ?? 0), 0);

      return {
        trajectoryId,
        status:        'completed',
        success,
        verdict,
        totalReward,
        stepCount:     traj.steps.length,
        learningTriggered: traj.metrics?.learningTriggered ?? false,
        endedAt:       traj.endedAt?.toISOString() ?? new Date().toISOString(),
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
        status:    { type: 'string', enum: ['active', 'success', 'failure', 'partial'], description: 'Filter by verdict/status' },
        agentType: { type: 'string', enum: VALID_AGENT_TYPES, description: 'Filter by agent type' },
        limit:     { type: 'number', minimum: 1, maximum: 100, description: 'Max results (default 20)' },
      },
    },
    handler: async (input) => {
      const inp  = input as Record<string, unknown>;
      const lim  = typeof inp.limit === 'number' ? Math.min(100, inp.limit) : 20;
      const sona = getSonaManager();

      const filter: { agentType?: AgentType; verdict?: 'active' | 'success' | 'failure' | 'partial' } = {};
      if (inp.agentType) filter.agentType = assertAgentType(inp.agentType);
      if (inp.status)    filter.verdict   = inp.status as typeof filter.verdict;

      const trajs = sona.listTrajectories(filter).slice(0, lim);

      return {
        trajectories: trajs.map(t => ({
          id:          t.id,
          agentType:   t.agentType,
          verdict:     t.verdict ?? 'active',
          stepCount:   t.steps.length,
          totalReward: t.steps.reduce((s, st) => s + (st.reward ?? 0), 0),
          startedAt:   t.startedAt.toISOString(),
          endedAt:     t.endedAt?.toISOString(),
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
      'Find semantically similar learned patterns from SONA\'s knowledge base. ' +
      'Uses LanceDB vector search (384-dim cosine similarity) via Phase 6+7. ' +
      'Call this before starting a task to get relevant past learnings.',
    inputSchema: {
      type: 'object',
      properties: {
        query:     { type: 'string', maxLength: 4096, description: 'What you are trying to do' },
        agentType: { type: 'string', enum: VALID_AGENT_TYPES, description: 'Filter by agent type (optional)' },
        topK:      { type: 'number', minimum: 1, maximum: 20, description: 'Max patterns to return (default 5)' },
        threshold: { type: 'number', minimum: 0, maximum: 1,  description: 'Min similarity threshold (default 0.5)' },
      },
      required: ['query'],
    },
    handler: async (input) => {
      const inp       = input as Record<string, unknown>;
      const query     = assertString(inp.query, 'query', 4096);
      const topK      = typeof inp.topK      === 'number' ? Math.min(20, inp.topK) : 5;
      const threshold = typeof inp.threshold === 'number' ? inp.threshold          : 0.5;

      const sona    = getSonaManager();
      const results = await sona.findPatterns(query, topK);

      const filtered = results.filter(r => r.similarity >= threshold);

      return {
        patterns: filtered.map(r => ({
          id:          r.pattern.id,
          content:     r.pattern.content,
          agentType:   r.pattern.agentType,
          category:    r.pattern.category,
          confidence:  r.pattern.confidence,
          similarity:  Math.round(r.similarity * 1000) / 1000,
          usageCount:  r.pattern.usageCount,
        })),
        total: filtered.length,
        query,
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
      'Apply a micro-LoRA adaptation â€” adjust the MoE router bandit weights for a specific agent type. ' +
      'boost-reward nudges the agent\'s UCB1 score up; penalise-pattern nudges it down.',
    inputSchema: {
      type: 'object',
      properties: {
        agentType:      { type: 'string', enum: VALID_AGENT_TYPES },
        adaptationType: {
          type: 'string',
          enum: ['boost-reward', 'penalise-pattern', 'reset-weights'],
          description: 'Type of adaptation',
        },
        strength: {
          type: 'number',
          minimum: 0,
          maximum: 1,
          description: 'Adaptation strength 0â€“1 (default 0.1)',
        },
      },
      required: ['agentType', 'adaptationType'],
    },
    handler: async (input) => {
      const inp            = input as Record<string, unknown>;
      const agentType      = assertAgentType(inp.agentType);
      const adaptationType = assertString(inp.adaptationType, 'adaptationType', 64);
      const strength       = typeof inp.strength === 'number' ? inp.strength : 0.1;

      const sona   = getSonaManager();
      const result = sona.applyMicroLora(
        agentType,
        adaptationType as 'boost-reward' | 'penalise-pattern' | 'reset-weights',
        strength,
      );

      return {
        agentType,
        adaptationType,
        strength,
        ...result,
        stats: sona.getStats(),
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
      'Force a SONA consolidation cycle â€” processes all successful trajectories, ' +
      'extracts patterns, embeds them via LanceDB, and saves to disk. ' +
      'Equivalent to Ruflo\'s agentdb_consolidate.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    handler: async () => {
      const sona   = getSonaManager();
      const result = await sona.forceLearn();
      const stats  = sona.getStats();

      return {
        ...result,
        learnCycles:   stats.learnCycles,
        totalPatterns: stats.patterns.total,
        ranAt:         new Date().toISOString(),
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
    description: 'Get SONA statistics â€” trajectories, patterns, learn cycles, MoE routing, and uptime.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    handler: async () => {
      const sona  = getSonaManager();
      const stats = sona.getStats();

      return {
        enabled:         stats.enabled,
        trajectories:    stats.trajectories,
        patterns:        stats.patterns,
        reasoningChains: stats.reasoningChains,
        learnCycles:     stats.learnCycles,
        loraAdaptations: stats.loraAdaptations,
        uptimeMs:        stats.uptime,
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
      const inp      = input as Record<string, unknown>;
      const enabled  = inp.enabled === true;
      const sona     = getSonaManager();
      const previous = sona.isEnabled();

      sona.setEnabled(enabled);

      return { enabled, previous, changedAt: new Date().toISOString() };
    },
    category: 'sona',
    tags: ['sona', 'config'],
  },
];
