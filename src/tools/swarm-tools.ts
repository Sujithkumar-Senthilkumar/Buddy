/**
 * Buddy MCP Tools — Swarm Tools
 *
 * Tool group 2: swarm/init, swarm/status, swarm/scale
 *
 * Phase 2: file-based state persistence to .buddy/swarm/swarm-state.json
 * Real swarm coordinator wired in Phase 5.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { MCPTool } from '../mcp/types.js';
import { getBuddyDir } from '../utils/workspace-root.js';

// ============================================================================
// Storage
// ============================================================================

const getSwarmDir = () => getBuddyDir('swarm');
const STATE_FILE = 'swarm-state.json';

export type SwarmTopology =
  | 'hierarchical' | 'mesh' | 'adaptive' | 'collective' | 'hierarchical-mesh';

export type SwarmStatus =
  | 'initializing' | 'running' | 'paused' | 'shutting_down' | 'terminated';

export type ConsensusMechanism = 'majority' | 'unanimous' | 'weighted' | 'none';
export type FailureHandling    = 'retry' | 'failover' | 'ignore';
export type CommProtocol       = 'direct' | 'message-bus' | 'pubsub';

export interface SwarmConfig {
  communicationProtocol: CommProtocol;
  consensusMechanism: ConsensusMechanism;
  failureHandling: FailureHandling;
  loadBalancing: boolean;
  autoScaling: boolean;
}

export interface SwarmRecord {
  swarmId: string;
  topology: SwarmTopology;
  maxAgents: number;
  status: SwarmStatus;
  agents: string[];
  tasks: string[];
  config: SwarmConfig;
  createdAt: string;
  updatedAt: string;
  pid: number;
}

interface SwarmStore {
  swarms: Record<string, SwarmRecord>;
  version: string;
}

function swarmDir(): string { return resolve(getSwarmDir()); }
function swarmPath(): string { return join(swarmDir(), STATE_FILE); }

function ensureDir(): void {
  if (!existsSync(swarmDir())) mkdirSync(swarmDir(), { recursive: true, mode: 0o700 });
}

function load(): SwarmStore {
  try {
    if (existsSync(swarmPath())) {
      return JSON.parse(readFileSync(swarmPath(), 'utf-8')) as SwarmStore;
    }
  } catch { /* fall through */ }
  return { swarms: {}, version: '1.0.0' };
}

function save(store: SwarmStore): void {
  ensureDir();
  writeFileSync(swarmPath(), JSON.stringify(store, null, 2), 'utf-8');
}

// ============================================================================
// Validation helpers
// ============================================================================

const VALID_TOPOLOGIES: SwarmTopology[] = [
  'hierarchical', 'mesh', 'adaptive', 'collective', 'hierarchical-mesh',
];

const DEFAULT_CONFIG: SwarmConfig = {
  communicationProtocol: 'message-bus',
  consensusMechanism: 'majority',
  failureHandling: 'retry',
  loadBalancing: true,
  autoScaling: false,
};

function assertTopology(value: unknown): SwarmTopology {
  if (typeof value !== 'string' || !VALID_TOPOLOGIES.includes(value as SwarmTopology)) {
    throw new Error(`topology must be one of: ${VALID_TOPOLOGIES.join(', ')}`);
  }
  return value as SwarmTopology;
}

function assertString(value: unknown, field: string, maxLen = 64): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > maxLen) throw new Error(`${field} exceeds max length ${maxLen}`);
  return value;
}

// ============================================================================
// Tools
// ============================================================================

export const swarmTools: MCPTool[] = [
  // --------------------------------------------------------------------------
  // swarm/init
  // --------------------------------------------------------------------------
  {
    name: 'swarm/init',
    description:
      'Initialize a Buddy swarm with the specified topology and agent configuration. ' +
      'The swarm coordinates multiple agents working in parallel on complex tasks. ' +
      'Returns a swarmId for subsequent swarm operations.',
    inputSchema: {
      type: 'object',
      properties: {
        topology: {
          type: 'string',
          enum: VALID_TOPOLOGIES,
          description:
            'Swarm topology: hierarchical (best anti-drift, default), mesh (peer-to-peer), ' +
            'adaptive (dynamic switching), collective (all equal), hierarchical-mesh (hybrid)',
        },
        maxAgents: {
          type: 'number',
          minimum: 1,
          maximum: 100,
          description: 'Maximum number of agents in the swarm (default 15)',
        },
        config: {
          type: 'object',
          description: 'Advanced swarm configuration (optional)',
          properties: {
            communicationProtocol: {
              type: 'string',
              enum: ['direct', 'message-bus', 'pubsub'],
            },
            consensusMechanism: {
              type: 'string',
              enum: ['majority', 'unanimous', 'weighted', 'none'],
            },
            failureHandling: {
              type: 'string',
              enum: ['retry', 'failover', 'ignore'],
            },
            loadBalancing: { type: 'boolean' },
            autoScaling:   { type: 'boolean' },
          },
        },
      },
      required: ['topology'],
    },
    handler: async (input) => {
      const inp       = input as Record<string, unknown>;
      const topology  = assertTopology(inp.topology);
      const maxAgents = typeof inp.maxAgents === 'number' ? inp.maxAgents : 15;

      if (maxAgents < 1 || maxAgents > 100) {
        throw new Error('maxAgents must be between 1 and 100');
      }

      const userCfg   = (inp.config ?? {}) as Partial<SwarmConfig>;
      const config: SwarmConfig = { ...DEFAULT_CONFIG, ...userCfg };

      const store   = load();
      const swarmId = `swarm-${randomBytes(4).toString('hex')}`;
      const now     = new Date().toISOString();

      const record: SwarmRecord = {
        swarmId,
        topology,
        maxAgents,
        status: 'running',
        agents: [],
        tasks:  [],
        config,
        createdAt: now,
        updatedAt: now,
        pid: process.pid,
      };

      store.swarms[swarmId] = record;
      save(store);

      return {
        swarmId,
        topology,
        maxAgents,
        config,
        status: 'running',
        initializedAt: now,
      };
    },
    category: 'swarm',
    tags: ['swarm', 'lifecycle', 'init'],
  },

  // --------------------------------------------------------------------------
  // swarm/status
  // --------------------------------------------------------------------------
  {
    name: 'swarm/status',
    description:
      'Get the current status, agent list, and metrics for a swarm. ' +
      'Returns topology, active agents, queued tasks, and health.',
    inputSchema: {
      type: 'object',
      properties: {
        swarmId: {
          type: 'string',
          description: 'Swarm ID (returned by swarm/init). Omit to get status of all swarms.',
        },
      },
    },
    handler: async (input) => {
      const inp   = input as Record<string, unknown>;
      const store = load();

      if (inp.swarmId) {
        const swarmId = assertString(inp.swarmId, 'swarmId');
        const swarm   = store.swarms[swarmId];
        if (!swarm) throw new Error(`Swarm not found: ${swarmId}`);
        return {
          swarmId: swarm.swarmId,
          topology: swarm.topology,
          maxAgents: swarm.maxAgents,
          status: swarm.status,
          agents: swarm.agents,
          tasks: swarm.tasks,
          config: swarm.config,
          agentCount: swarm.agents.length,
          taskCount:  swarm.tasks.length,
          createdAt:  swarm.createdAt,
          updatedAt:  swarm.updatedAt,
        };
      }

      // All swarms
      const swarms = Object.values(store.swarms);
      return {
        swarms: swarms.map(s => ({
          swarmId: s.swarmId,
          topology: s.topology,
          status: s.status,
          agentCount: s.agents.length,
          taskCount:  s.tasks.length,
          createdAt:  s.createdAt,
        })),
        total: swarms.length,
        running: swarms.filter(s => s.status === 'running').length,
      };
    },
    category: 'swarm',
    tags: ['swarm', 'status'],
  },

  // --------------------------------------------------------------------------
  // swarm/scale
  // --------------------------------------------------------------------------
  {
    name: 'swarm/scale',
    description:
      'Scale a swarm up or down by changing the maxAgents limit. ' +
      'Scaling down terminates idle agents first.',
    inputSchema: {
      type: 'object',
      properties: {
        swarmId: {
          type: 'string',
          description: 'Swarm ID to scale',
        },
        maxAgents: {
          type: 'number',
          minimum: 1,
          maximum: 100,
          description: 'New maxAgents value',
        },
      },
      required: ['swarmId', 'maxAgents'],
    },
    handler: async (input) => {
      const inp       = input as Record<string, unknown>;
      const swarmId   = assertString(inp.swarmId, 'swarmId');
      const maxAgents = typeof inp.maxAgents === 'number' ? inp.maxAgents : null;

      if (maxAgents === null || maxAgents < 1 || maxAgents > 100) {
        throw new Error('maxAgents must be between 1 and 100');
      }

      const store = load();
      const swarm = store.swarms[swarmId];
      if (!swarm) throw new Error(`Swarm not found: ${swarmId}`);
      if (swarm.status === 'terminated') throw new Error(`Cannot scale a terminated swarm`);

      const previous    = swarm.maxAgents;
      swarm.maxAgents   = maxAgents;
      swarm.updatedAt   = new Date().toISOString();
      save(store);

      return {
        swarmId,
        previousMaxAgents: previous,
        newMaxAgents: maxAgents,
        direction: maxAgents > previous ? 'up' : maxAgents < previous ? 'down' : 'unchanged',
        scaledAt: swarm.updatedAt,
      };
    },
    category: 'swarm',
    tags: ['swarm', 'scale'],
  },
];
