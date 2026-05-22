/**
 * Buddy MCP Tools — Agent Tools
 *
 * Tool group 1: agent/spawn, agent/list, agent/terminate, agent/status
 *
 * Phase 4: wired into the real AgentManager (child_process.fork-based).
 * The Phase 2 file-based store is replaced by live AgentManager state.
 */

import type { MCPTool } from '../mcp/types.js';
import { getAgentManager } from '../agents/index.js';
import type { AgentType } from '../agents/types.js';

// ============================================================================
// Validation helpers
// ============================================================================

const VALID_TYPES: AgentType[] = [
  'coder', 'tester', 'reviewer', 'architect',
  'security', 'devops', 'researcher', 'docs',
  'frontend', 'backend',
];

function assertAgentType(value: unknown): AgentType {
  if (typeof value !== 'string' || !VALID_TYPES.includes(value as AgentType)) {
    throw new Error(`agentType must be one of: ${VALID_TYPES.join(', ')}`);
  }
  return value as AgentType;
}

function assertString(value: unknown, field: string, maxLen = 1024): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > maxLen) throw new Error(`${field} exceeds max length ${maxLen}`);
  return value;
}

// ============================================================================
// Helper — convert AgentState dates to ISO strings for JSON responses
// ============================================================================

function stateToResponse(state: import('../agents/types.js').AgentState) {
  return {
    id:             state.id,
    type:           state.type,
    status:         state.status,
    role:           state.role,
    currentTask:    state.currentTask,
    namespace:      state.namespace,
    pid:            state.pid,
    completedTasks: state.completedTasks,
    failedTasks:    state.failedTasks,
    totalTokensUsed: state.totalTokensUsed,
    startedAt:      state.startedAt.toISOString(),
    lastActivityAt: state.lastActivityAt.toISOString(),
  };
}

// ============================================================================
// Tools
// ============================================================================

export const agentTools: MCPTool[] = [
  // --------------------------------------------------------------------------
  // agent/spawn
  // --------------------------------------------------------------------------
  {
    name: 'agent/spawn',
    description:
      'Spawn a new Buddy agent of the specified type. Assigns it a task immediately if provided. ' +
      'Returns the agent ID and initial status. Agents run as background workers.',
    inputSchema: {
      type: 'object',
      properties: {
        agentType: {
          type: 'string',
          enum: VALID_TYPES,
          description: 'Type of agent to spawn (coder, tester, reviewer, architect, security, devops, researcher, docs, frontend, backend)',
        },
        task: {
          type: 'string',
          maxLength: 4096,
          description: 'Task description to assign immediately (optional)',
        },
        namespace: {
          type: 'string',
          maxLength: 128,
          description: 'Memory namespace for this agent (optional)',
        },
        maxTokens: {
          type: 'number',
          minimum: 256,
          maximum: 32768,
          description: 'Token budget for this agent (default 4096)',
        },
        metadata: {
          type: 'object',
          description: 'Arbitrary metadata attached to the agent',
        },
      },
      required: ['agentType'],
    },
    handler: async (input) => {
      const inp       = input as Record<string, unknown>;
      const type      = assertAgentType(inp.agentType);
      const task      = inp.task      != null ? assertString(inp.task, 'task', 4096) : undefined;
      const namespace = inp.namespace != null ? assertString(inp.namespace, 'namespace', 128) : undefined;
      const maxTokens = typeof inp.maxTokens === 'number' ? inp.maxTokens : 4096;

      if (maxTokens < 256 || maxTokens > 32768) {
        throw new Error('maxTokens must be between 256 and 32768');
      }

      const manager = getAgentManager();

      // Spawn without inline task so we can capture the result synchronously
      const state = await manager.spawn(type, undefined, { namespace, maxTokens });

      let result:     string | undefined;
      let durationMs: number | undefined;
      let tokensUsed: number | undefined;

      if (task) {
        const taskResult = await manager.assignTask(state.id, task, namespace);
        result     = taskResult.result;
        durationMs = taskResult.durationMs;
        tokensUsed = taskResult.tokensUsed;
      }

      return {
        ...stateToResponse(manager.getAgent(state.id) ?? state),
        result,
        durationMs,
        tokensUsed,
      };
    },
    category: 'agent',
    tags: ['agent', 'lifecycle', 'spawn'],
  },

  // --------------------------------------------------------------------------
  // agent/list
  // --------------------------------------------------------------------------
  {
    name: 'agent/list',
    description:
      'List all Buddy agents and their current status. ' +
      'Optionally filter by status (spawning, idle, busy, error, terminated) or type.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['spawning', 'idle', 'busy', 'error', 'terminated'],
          description: 'Filter by agent status (optional)',
        },
        type: {
          type: 'string',
          enum: VALID_TYPES,
          description: 'Filter by agent type (optional)',
        },
      },
    },
    handler: async (input) => {
      const inp     = input as Record<string, unknown>;
      const manager = getAgentManager();
      const agents  = manager.listAgents({
        status: inp.status as import('../agents/types.js').AgentStatus | undefined,
        type:   inp.type   as AgentType | undefined,
      });

      return {
        agents: agents.map(stateToResponse),
        total:  agents.length,
        metrics: manager.getMetrics(),
      };
    },
    category: 'agent',
    tags: ['agent', 'list'],
  },

  // --------------------------------------------------------------------------
  // agent/terminate
  // --------------------------------------------------------------------------
  {
    name: 'agent/terminate',
    description:
      'Terminate a running Buddy agent by ID. ' +
      'Sends a graceful shutdown signal; force-kills after 2 s if needed.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: {
          type: 'string',
          description: 'ID of the agent to terminate',
        },
      },
      required: ['agentId'],
    },
    handler: async (input) => {
      const inp     = input as Record<string, unknown>;
      const agentId = assertString(inp.agentId, 'agentId', 64);
      const manager = getAgentManager();

      const before = manager.getAgent(agentId);
      if (!before) throw new Error(`Agent not found: ${agentId}`);
      if (before.status === 'terminated') {
        return { agentId, status: 'terminated', message: 'Agent was already terminated' };
      }

      await manager.terminate(agentId);
      const after = manager.getAgent(agentId);

      return {
        agentId,
        type:          before.type,
        status:        after?.status ?? 'terminated',
        terminatedAt:  new Date().toISOString(),
      };
    },
    category: 'agent',
    tags: ['agent', 'lifecycle', 'terminate'],
  },

  // --------------------------------------------------------------------------
  // agent/status
  // --------------------------------------------------------------------------
  {
    name: 'agent/status',
    description: 'Get detailed status and metrics for a specific agent by ID.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: {
          type: 'string',
          description: 'ID of the agent',
        },
      },
      required: ['agentId'],
    },
    handler: async (input) => {
      const inp     = input as Record<string, unknown>;
      const agentId = assertString(inp.agentId, 'agentId', 64);
      const manager = getAgentManager();
      const state   = manager.getAgent(agentId);

      if (!state) throw new Error(`Agent not found: ${agentId}`);
      return stateToResponse(state);
    },
    category: 'agent',
    tags: ['agent', 'status'],
  },
];
