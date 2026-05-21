/**
 * Buddy MCP Tools — Agent Tools
 *
 * Tool group 1: agent/spawn, agent/list, agent/terminate, agent/status
 *
 * Phase 2: file-based state persistence to .buddy/agents/store.json
 * Real agent process spawning wired in Phase 4.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { MCPTool } from '../mcp/types.js';

// ============================================================================
// Storage
// ============================================================================

const STORE_DIR  = '.buddy/agents';
const STORE_FILE = 'store.json';

export type AgentType =
  | 'coder' | 'tester' | 'reviewer' | 'architect'
  | 'security' | 'devops' | 'researcher' | 'docs'
  | 'frontend' | 'backend';

export type AgentStatus = 'idle' | 'busy' | 'terminated';

export interface AgentRecord {
  id: string;
  type: AgentType;
  status: AgentStatus;
  task?: string;
  namespace?: string;
  maxTokens: number;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  taskCount: number;
}

interface AgentStore {
  agents: Record<string, AgentRecord>;
  version: string;
}

function storeDir(): string {
  return resolve(STORE_DIR);
}

function storePath(): string {
  return join(storeDir(), STORE_FILE);
}

function ensureDir(): void {
  if (!existsSync(storeDir())) mkdirSync(storeDir(), { recursive: true });
}

function load(): AgentStore {
  try {
    if (existsSync(storePath())) {
      return JSON.parse(readFileSync(storePath(), 'utf-8')) as AgentStore;
    }
  } catch { /* fall through */ }
  return { agents: {}, version: '1.0.0' };
}

function save(store: AgentStore): void {
  ensureDir();
  writeFileSync(storePath(), JSON.stringify(store, null, 2), 'utf-8');
}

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
      const inp = input as Record<string, unknown>;
      const type      = assertAgentType(inp.agentType);
      const task      = inp.task      != null ? assertString(inp.task, 'task', 4096) : undefined;
      const namespace = inp.namespace != null ? assertString(inp.namespace, 'namespace', 128) : undefined;
      const maxTokens = typeof inp.maxTokens === 'number' ? inp.maxTokens : 4096;

      if (maxTokens < 256 || maxTokens > 32768) {
        throw new Error('maxTokens must be between 256 and 32768');
      }

      const store = load();
      const id = `agent-${randomBytes(4).toString('hex')}`;
      const now = new Date().toISOString();

      const record: AgentRecord = {
        id,
        type,
        status: task ? 'busy' : 'idle',
        task,
        namespace,
        maxTokens,
        metadata: inp.metadata as Record<string, unknown> | undefined,
        createdAt: now,
        updatedAt: now,
        taskCount: task ? 1 : 0,
      };

      store.agents[id] = record;
      save(store);

      return {
        id,
        type,
        status: record.status,
        task,
        namespace,
        maxTokens,
        startedAt: now,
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
      'Optionally filter by status (idle, busy, terminated) or type.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['idle', 'busy', 'terminated'],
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
      const inp = input as Record<string, unknown>;
      const store = load();
      let agents = Object.values(store.agents);

      if (inp.status) agents = agents.filter(a => a.status === inp.status);
      if (inp.type)   agents = agents.filter(a => a.type   === inp.type);

      return {
        agents: agents.map(a => ({
          id: a.id,
          type: a.type,
          status: a.status,
          task: a.task,
          namespace: a.namespace,
          taskCount: a.taskCount,
          createdAt: a.createdAt,
          updatedAt: a.updatedAt,
        })),
        total: agents.length,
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
      'Marks it as terminated and frees its resources.',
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
      const inp = input as Record<string, unknown>;
      const agentId = assertString(inp.agentId, 'agentId', 64);

      const store = load();
      const agent = store.agents[agentId];

      if (!agent) {
        throw new Error(`Agent not found: ${agentId}`);
      }
      if (agent.status === 'terminated') {
        return { agentId, status: 'terminated', message: 'Agent was already terminated' };
      }

      agent.status    = 'terminated';
      agent.updatedAt = new Date().toISOString();
      save(store);

      return {
        agentId,
        type: agent.type,
        status: 'terminated',
        terminatedAt: agent.updatedAt,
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
    description:
      'Get detailed status and metrics for a specific agent by ID.',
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
      const inp = input as Record<string, unknown>;
      const agentId = assertString(inp.agentId, 'agentId', 64);

      const store = load();
      const agent = store.agents[agentId];

      if (!agent) {
        throw new Error(`Agent not found: ${agentId}`);
      }

      return {
        id: agent.id,
        type: agent.type,
        status: agent.status,
        task: agent.task,
        namespace: agent.namespace,
        maxTokens: agent.maxTokens,
        metadata: agent.metadata,
        taskCount: agent.taskCount,
        createdAt: agent.createdAt,
        updatedAt: agent.updatedAt,
      };
    },
    category: 'agent',
    tags: ['agent', 'status'],
  },
];
