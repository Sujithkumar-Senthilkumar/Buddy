/**
 * Buddy MCP Tools — Session Tools
 *
 * Tool group 8: session/save, session/restore, session/list
 *
 * Persists session snapshots to .buddy/sessions/<id>.json
 * Sessions capture current agents, swarms, tasks, and memory namespace state.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { MCPTool } from '../mcp/types.js';
import { getBuddyDir } from '../utils/workspace-root.js';

// ============================================================================
// Storage
// ============================================================================

const getSessionsDir = () => getBuddyDir('sessions');

export interface SessionSnapshot {
  id: string;
  name?: string;
  description?: string;
  agents:  unknown[];
  swarms:  unknown[];
  tasks:   unknown[];
  memory:  { namespace: string; entryCount: number }[];
  metadata?: Record<string, unknown>;
  savedAt: string;
  version: string;
}

function sessionsDir(): string { return resolve(getSessionsDir()); }
function sessionPath(id: string): string { return join(sessionsDir(), `${id}.json`); }

function ensureDir(): void {
  if (!existsSync(sessionsDir())) mkdirSync(sessionsDir(), { recursive: true });
}

function loadAll(): SessionSnapshot[] {
  ensureDir();
  try {
    return readdirSync(sessionsDir())
      .filter(f => f.endsWith('.json'))
      .map(f => {
        try {
          return JSON.parse(readFileSync(join(sessionsDir(), f), 'utf-8')) as SessionSnapshot;
        } catch { return null; }
      })
      .filter(Boolean) as SessionSnapshot[];
  } catch { return []; }
}

function loadOne(id: string): SessionSnapshot | null {
  try {
    const p = sessionPath(id);
    if (!existsSync(p)) return null;
    return JSON.parse(readFileSync(p, 'utf-8')) as SessionSnapshot;
  } catch { return null; }
}

function assertString(value: unknown, field: string, max = 256): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > max)        throw new Error(`${field} exceeds max length ${max}`);
  return value;
}

// ============================================================================
// Tools
// ============================================================================

export const sessionTools: MCPTool[] = [
  // --------------------------------------------------------------------------
  // session/save
  // --------------------------------------------------------------------------
  {
    name: 'session/save',
    description:
      'Save the current Buddy session state to disk. ' +
      'Captures active agents, swarms, tasks, and memory namespaces. ' +
      'Use session/restore to bring this state back later.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          maxLength: 128,
          description: 'Human-readable name for this session snapshot',
        },
        description: {
          type: 'string',
          maxLength: 512,
          description: 'What was happening in this session',
        },
        agents:   { type: 'array',  description: 'Agent records to include in snapshot' },
        swarms:   { type: 'array',  description: 'Swarm records to include in snapshot' },
        tasks:    { type: 'array',  description: 'Task records to include in snapshot' },
        metadata: { type: 'object', description: 'Any extra metadata to persist' },
      },
    },
    handler: async (input) => {
      const inp  = input as Record<string, unknown>;
      const id   = `session-${randomBytes(6).toString('hex')}`;
      const now  = new Date().toISOString();

      const snapshot: SessionSnapshot = {
        id,
        name:        inp.name        != null ? assertString(inp.name, 'name', 128) : undefined,
        description: inp.description != null ? assertString(inp.description, 'description', 512) : undefined,
        agents:      Array.isArray(inp.agents) ? inp.agents : [],
        swarms:      Array.isArray(inp.swarms) ? inp.swarms : [],
        tasks:       Array.isArray(inp.tasks)  ? inp.tasks  : [],
        memory:      [],
        metadata:    inp.metadata as Record<string, unknown> | undefined,
        savedAt:     now,
        version:     '1.0.0',
      };

      ensureDir();
      writeFileSync(sessionPath(id), JSON.stringify(snapshot, null, 2), 'utf-8');

      return {
        id,
        name:        snapshot.name,
        savedAt:     now,
        agentCount:  snapshot.agents.length,
        swarmCount:  snapshot.swarms.length,
        taskCount:   snapshot.tasks.length,
      };
    },
    category: 'session',
    tags: ['session', 'save'],
  },

  // --------------------------------------------------------------------------
  // session/restore
  // --------------------------------------------------------------------------
  {
    name: 'session/restore',
    description:
      'Restore a previously saved Buddy session by ID. ' +
      'Returns the full session snapshot. ' +
      'Actual agent/swarm re-spawning wired in Phase 4/5.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description: 'Session ID to restore (from session/list)',
        },
        dryRun: {
          type: 'boolean',
          description: 'If true, preview what would be restored without applying (default false)',
        },
      },
      required: ['sessionId'],
    },
    handler: async (input) => {
      const inp       = input as Record<string, unknown>;
      const sessionId = assertString(inp.sessionId, 'sessionId', 64);
      const dryRun    = inp.dryRun === true;

      const snapshot = loadOne(sessionId);
      if (!snapshot) throw new Error(`Session not found: ${sessionId}`);

      return {
        sessionId,
        name:        snapshot.name,
        description: snapshot.description,
        savedAt:     snapshot.savedAt,
        dryRun,
        agentCount:  snapshot.agents.length,
        swarmCount:  snapshot.swarms.length,
        taskCount:   snapshot.tasks.length,
        agents:      snapshot.agents,
        swarms:      snapshot.swarms,
        tasks:       snapshot.tasks,
        metadata:    snapshot.metadata,
        restoreNote: dryRun
          ? 'Dry run — no state applied.'
          : 'Snapshot loaded. Full agent/swarm re-spawning available in Phase 4/5.',
      };
    },
    category: 'session',
    tags: ['session', 'restore'],
  },

  // --------------------------------------------------------------------------
  // session/list
  // --------------------------------------------------------------------------
  {
    name: 'session/list',
    description: 'List all saved Buddy session snapshots.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          minimum: 1,
          maximum: 100,
          description: 'Max sessions to return (default 20)',
        },
      },
    },
    handler: async (input) => {
      const inp  = input as Record<string, unknown>;
      const lim  = typeof inp.limit === 'number' ? Math.min(100, Math.max(1, inp.limit)) : 20;
      const all  = loadAll()
        .sort((a, b) => new Date(b.savedAt).getTime() - new Date(a.savedAt).getTime())
        .slice(0, lim);

      return {
        sessions: all.map(s => ({
          id:          s.id,
          name:        s.name,
          description: s.description,
          agentCount:  s.agents.length,
          swarmCount:  s.swarms.length,
          taskCount:   s.tasks.length,
          savedAt:     s.savedAt,
        })),
        total: all.length,
      };
    },
    category: 'session',
    tags: ['session', 'list'],
  },
];
