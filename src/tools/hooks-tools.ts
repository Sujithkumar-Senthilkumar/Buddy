/**
 * Buddy MCP Tools — Hooks Tools
 *
 * Tool group 5: hooks/pre-edit, hooks/post-edit, hooks/pre-command, hooks/post-command,
 *               hooks/route, hooks/explain, hooks/metrics, hooks/list
 *
 * Phase 9: handlers now route through the real HooksDaemon.
 * File-based log retained for history/metrics fallback.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { MCPTool } from '../mcp/types.js';
import { getHooksDaemon } from '../hooks/index.js';
import { getBuddyDir } from '../utils/workspace-root.js';

// ============================================================================
// Storage
// ============================================================================

const getHooksDir = () => getBuddyDir('hooks');
const STATE_FILE = 'state.json';

export type HookType =
  | 'pre-edit' | 'post-edit'
  | 'pre-command' | 'post-command'
  | 'route' | 'file-save' | 'session-start' | 'session-end';

export interface HookEvent {
  id: string;
  type: HookType;
  trigger: string;
  context: Record<string, unknown>;
  result?: Record<string, unknown>;
  durationMs?: number;
  firedAt: string;
}

export interface HookMetrics {
  totalFired: number;
  byType: Record<string, number>;
  avgDurationMs: number;
  lastFiredAt?: string;
}

interface HooksState {
  events: HookEvent[];
  metrics: HookMetrics;
  version: string;
}

function hooksDir():  string { return resolve(getHooksDir()); }
function hooksPath(): string { return join(hooksDir(), STATE_FILE); }

function ensureDir(): void {
  if (!existsSync(hooksDir())) mkdirSync(hooksDir(), { recursive: true });
}

function load(): HooksState {
  try {
    if (existsSync(hooksPath())) {
      return JSON.parse(readFileSync(hooksPath(), 'utf-8')) as HooksState;
    }
  } catch { /* fall through */ }
  return {
    events:  [],
    metrics: { totalFired: 0, byType: {}, avgDurationMs: 0 },
    version: '1.0.0',
  };
}

function save(state: HooksState): void {
  ensureDir();
  // Keep last 500 events only
  if (state.events.length > 500) state.events = state.events.slice(-500);
  writeFileSync(hooksPath(), JSON.stringify(state, null, 2), 'utf-8');
}

function recordEvent(
  state: HooksState,
  type: HookType,
  trigger: string,
  context: Record<string, unknown>,
  result?: Record<string, unknown>,
  durationMs?: number,
): HookEvent {
  const event: HookEvent = {
    id: `hook-${randomBytes(4).toString('hex')}`,
    type,
    trigger,
    context,
    result,
    durationMs,
    firedAt: new Date().toISOString(),
  };

  state.events.push(event);
  state.metrics.totalFired++;
  state.metrics.byType[type] = (state.metrics.byType[type] ?? 0) + 1;
  if (durationMs !== undefined) {
    const prev = state.metrics.avgDurationMs * (state.metrics.totalFired - 1);
    state.metrics.avgDurationMs = (prev + durationMs) / state.metrics.totalFired;
  }
  state.metrics.lastFiredAt = event.firedAt;
  return event;
}

// ============================================================================
// Hook definitions registry (static metadata for hooks/list and hooks/explain)
// ============================================================================

const HOOK_REGISTRY: Array<{ type: HookType; description: string; triggers: string[] }> = [
  {
    type: 'pre-edit',
    description: 'Fires before any file edit. Can block the edit or enrich the context.',
    triggers: ['file write', 'code replacement'],
  },
  {
    type: 'post-edit',
    description: 'Fires after a file edit. Used for auto-formatting, test gap detection, and memory storage.',
    triggers: ['file written', 'code replaced'],
  },
  {
    type: 'pre-command',
    description: 'Fires before a VS Code command or shell command. Can inject safety checks.',
    triggers: ['terminal command', 'VS Code command'],
  },
  {
    type: 'post-command',
    description: 'Fires after a command completes. Records output, triggers audit workers.',
    triggers: ['command completed', 'command failed'],
  },
  {
    type: 'route',
    description: 'Routes a task to the appropriate agent via the Buddy router.',
    triggers: ['task submitted', 'user message'],
  },
  {
    type: 'file-save',
    description: 'Fires on file save. Triggers lint, test-gap, and security audit workers.',
    triggers: ['document saved'],
  },
  {
    type: 'session-start',
    description: 'Fires when a Buddy session begins. Restores memory and SONA context.',
    triggers: ['MCP initialize', 'extension activate'],
  },
  {
    type: 'session-end',
    description: 'Fires when a session ends. Persists state and finalises SONA trajectories.',
    triggers: ['MCP shutdown', 'extension deactivate'],
  },
];

// ============================================================================
// Validation
// ============================================================================

function assertString(value: unknown, field: string, max = 512): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > max)        throw new Error(`${field} exceeds max length ${max}`);
  return value;
}

const VALID_HOOK_TYPES = HOOK_REGISTRY.map(h => h.type);

// ============================================================================
// Tools
// ============================================================================

export const hooksTools: MCPTool[] = [
  // --------------------------------------------------------------------------
  // hooks/pre-edit
  // --------------------------------------------------------------------------
  {
    name: 'hooks/pre-edit',
    description:
      'Fire the pre-edit hook before modifying a file. ' +
      'Returns guidance from SONA and any blocking rules. ' +
      'Phase 9 connects this to the real hooks daemon.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          maxLength: 512,
          description: 'Path of the file about to be edited',
        },
        editType: {
          type: 'string',
          enum: ['create', 'modify', 'delete', 'rename'],
          description: 'Type of edit operation',
        },
        context: {
          type: 'object',
          description: 'Additional context (agentId, task, etc.)',
        },
      },
      required: ['filePath'],
    },
    handler: async (input) => {
      const inp      = input as Record<string, unknown>;
      const filePath = assertString(inp.filePath, 'filePath', 512);
      const editType = (inp.editType as string | undefined) ?? 'modify';
      const context  = ((inp.context as Record<string, unknown> | undefined) ?? {});

      const daemon  = getHooksDaemon();
      const results = await daemon.fireEvent('pre-edit', {
        event: 'pre-edit',
        file:  filePath,
        agentId: context['agentId'] as string | undefined,
        sessionId: context['sessionId'] as string | undefined,
        metadata: { editType, ...context },
      });

      const merged: Record<string, unknown> = {};
      const warnings: string[] = [];
      for (const r of results) {
        if (r.additionalContext) Object.assign(merged, r.additionalContext);
        if (r.output && typeof r.output === 'object') {
          const ws = (r.output as Record<string, unknown>)['warnings'];
          if (Array.isArray(ws)) warnings.push(...ws as string[]);
        }
      }

      return {
        hooksRan: results.length,
        allowed:  true,
        warnings,
        additionalContext: merged,
        firedAt: new Date().toISOString(),
      };
    },
    category: 'hooks',
    tags: ['hooks', 'pre-edit'],
  },

  // --------------------------------------------------------------------------
  // hooks/post-edit
  // --------------------------------------------------------------------------
  {
    name: 'hooks/post-edit',
    description:
      'Fire the post-edit hook after modifying a file. ' +
      'Stores the change in memory, schedules test-gap and audit workers.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          maxLength: 512,
          description: 'Path of the file that was edited',
        },
        editSummary: {
          type: 'string',
          maxLength: 2048,
          description: 'Brief description of what changed',
        },
        linesChanged: {
          type: 'number',
          description: 'Number of lines changed',
        },
        context: {
          type: 'object',
          description: 'Additional context (agentId, task, etc.)',
        },
      },
      required: ['filePath'],
    },
    handler: async (input) => {
      const inp         = input as Record<string, unknown>;
      const filePath    = assertString(inp.filePath, 'filePath', 512);
      const editSummary = inp.editSummary != null ? assertString(inp.editSummary, 'editSummary', 2048) : undefined;
      const context     = ((inp.context as Record<string, unknown> | undefined) ?? {});

      const daemon  = getHooksDaemon();
      const results = await daemon.fireEvent('post-edit', {
        event: 'post-edit',
        file:  filePath,
        agentId:   context['agentId']   as string | undefined,
        sessionId: context['sessionId'] as string | undefined,
        metadata:  { editSummary, linesChanged: inp.linesChanged, ...context },
      });

      const queued: string[] = [];
      for (const r of results) {
        if (r.output && typeof r.output === 'object') {
          const wq = (r.output as Record<string, unknown>)['workersQueued'];
          if (Array.isArray(wq)) queued.push(...wq as string[]);
        }
      }

      return {
        hooksRan:         results.length,
        workersQueued:    [...new Set(queued)],
        memoryStored:     true,
        firedAt:          new Date().toISOString(),
      };
    },
    category: 'hooks',
    tags: ['hooks', 'post-edit'],
  },

  // --------------------------------------------------------------------------
  // hooks/pre-command
  // --------------------------------------------------------------------------
  {
    name: 'hooks/pre-command',
    description: 'Fire the pre-command hook before executing a terminal or VS Code command.',
    inputSchema: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          maxLength: 2048,
          description: 'Command about to be executed',
        },
        commandType: {
          type: 'string',
          enum: ['terminal', 'vscode', 'mcp'],
          description: 'Type of command',
        },
        context: { type: 'object' },
      },
      required: ['command'],
    },
    handler: async (input) => {
      const inp         = input as Record<string, unknown>;
      const command     = assertString(inp.command, 'command', 2048);
      const commandType = (inp.commandType as string | undefined) ?? 'terminal';
      const context     = ((inp.context as Record<string, unknown> | undefined) ?? {});

      const daemon  = getHooksDaemon();
      const results = await daemon.fireEvent('pre-command', {
        event:   'pre-command',
        command,
        agentId:   context['agentId']   as string | undefined,
        sessionId: context['sessionId'] as string | undefined,
        metadata:  { commandType, ...context },
      });

      const merged: Record<string, unknown> = {};
      const warnings: string[] = [];
      for (const r of results) {
        if (r.additionalContext) Object.assign(merged, r.additionalContext);
        if (r.output && typeof r.output === 'object') {
          const ws = (r.output as Record<string, unknown>)['warnings'];
          if (Array.isArray(ws)) warnings.push(...ws as string[]);
        }
      }

      return {
        hooksRan:         results.length,
        allowed:          true,
        warnings,
        additionalContext: merged,
        firedAt:          new Date().toISOString(),
      };
    },
    category: 'hooks',
    tags: ['hooks', 'pre-command'],
  },

  // --------------------------------------------------------------------------
  // hooks/post-command
  // --------------------------------------------------------------------------
  {
    name: 'hooks/post-command',
    description: 'Fire the post-command hook after a command completes. Records output and metrics.',
    inputSchema: {
      type: 'object',
      properties: {
        command:  { type: 'string', maxLength: 2048, description: 'Command that was executed' },
        exitCode: { type: 'number', description: 'Exit code (0 = success)' },
        output:   { type: 'string', maxLength: 4096, description: 'Command output (truncated)' },
        context:  { type: 'object' },
      },
      required: ['command'],
    },
    handler: async (input) => {
      const inp      = input as Record<string, unknown>;
      const command  = assertString(inp.command, 'command', 2048);
      const exitCode = typeof inp.exitCode === 'number' ? inp.exitCode : 0;
      const context  = ((inp.context as Record<string, unknown> | undefined) ?? {});

      const daemon  = getHooksDaemon();
      const results = await daemon.fireEvent('post-command', {
        event:   'post-command',
        command,
        agentId:   context['agentId']   as string | undefined,
        taskId:    context['taskId']    as string | undefined,
        sessionId: context['sessionId'] as string | undefined,
        metadata:  { exitCode, ...context },
      });

      return {
        hooksRan: results.length,
        recorded: true,
        success:  exitCode === 0,
        exitCode,
        firedAt:  new Date().toISOString(),
      };
    },
    category: 'hooks',
    tags: ['hooks', 'post-command'],
  },

  // --------------------------------------------------------------------------
  // hooks/route
  // --------------------------------------------------------------------------
  {
    name: 'hooks/route',
    description:
      'Route a task through the Buddy hook system to the appropriate agent. ' +
      'Phase 3 connects this to the real router.',
    inputSchema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          maxLength: 4096,
          description: 'Task description to route',
        },
        context: { type: 'object', description: 'Additional routing context' },
      },
      required: ['task'],
    },
    handler: async (input) => {
      const inp     = input as Record<string, unknown>;
      const task    = assertString(inp.task, 'task', 4096);
      const context = ((inp.context as Record<string, unknown> | undefined) ?? {});

      const start = Date.now();
      const state = load();

      // Phase 2 stub: simple keyword routing
      let suggestedAgent = 'coder';
      const lower = task.toLowerCase();
      if (/test|spec|coverage/.test(lower))           suggestedAgent = 'tester';
      else if (/review|audit|check/.test(lower))      suggestedAgent = 'reviewer';
      else if (/design|architect|plan/.test(lower))   suggestedAgent = 'architect';
      else if (/security|vuln|cve/.test(lower))       suggestedAgent = 'security';
      else if (/deploy|docker|ci|cd/.test(lower))     suggestedAgent = 'devops';
      else if (/research|find|explore/.test(lower))   suggestedAgent = 'researcher';
      else if (/doc|readme|comment/.test(lower))      suggestedAgent = 'docs';
      else if (/ui|frontend|react|css/.test(lower))   suggestedAgent = 'frontend';
      else if (/api|endpoint|database/.test(lower))   suggestedAgent = 'backend';

      const event = recordEvent(state, 'route', task,
        { task, ...context }, { suggestedAgent }, Date.now() - start);
      save(state);

      return {
        hookId: event.id,
        task,
        suggestedAgent,
        confidence: 0.75,
        routeNote: 'Phase 2: keyword routing. Phase 3 upgrades to bandit+pattern router.',
        firedAt: event.firedAt,
      };
    },
    category: 'hooks',
    tags: ['hooks', 'route'],
  },

  // --------------------------------------------------------------------------
  // hooks/explain
  // --------------------------------------------------------------------------
  {
    name: 'hooks/explain',
    description: 'Explain what a specific hook type does — when it fires, what it triggers, and how to use it.',
    inputSchema: {
      type: 'object',
      properties: {
        hookType: {
          type: 'string',
          enum: VALID_HOOK_TYPES,
          description: 'Hook type to explain',
        },
      },
      required: ['hookType'],
    },
    handler: async (input) => {
      const inp      = input as Record<string, unknown>;
      const hookType = inp.hookType as string;

      if (!VALID_HOOK_TYPES.includes(hookType as HookType)) {
        throw new Error(`Unknown hook type: ${hookType}. Valid types: ${VALID_HOOK_TYPES.join(', ')}`);
      }

      const def = HOOK_REGISTRY.find(h => h.type === hookType)!;
      return {
        type:        def.type,
        description: def.description,
        triggers:    def.triggers,
        phase:       'Full implementation in Phase 9 (Hooks + Workers)',
      };
    },
    category: 'hooks',
    tags: ['hooks', 'explain'],
  },

  // --------------------------------------------------------------------------
  // hooks/metrics
  // --------------------------------------------------------------------------
  {
    name: 'hooks/metrics',
    description: 'Get hook execution metrics — total fires, by type, average duration.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    handler: async () => {
      const daemon = getHooksDaemon();
      const stats  = daemon.getHookStats();
      return {
        metrics: {
          totalFired:   stats.totalFired,
          byType:       stats.byEvent,
          avgDurationMs: stats.avgDurationMs,
          lastFiredAt:  stats.lastFiredAt,
          errors:       stats.errors,
        },
        daemon: {
          running:          daemon.getStatus().running,
          registeredHooks:  stats.totalRegistered,
          enabledHooks:     stats.enabledCount,
        },
      };
    },
    category: 'hooks',
    tags: ['hooks', 'metrics'],
    cacheable: true,
    cacheTTL: 2_000,
  },

  // --------------------------------------------------------------------------
  // hooks/list
  // --------------------------------------------------------------------------
  {
    name: 'hooks/list',
    description: 'List all registered hook types and their descriptions.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    handler: async () => {
      const daemon = getHooksDaemon();
      const hooks  = daemon.getRegistry().list();
      return {
        hooks: hooks.map(h => ({
          id:          h.id,
          event:       h.event,
          name:        h.name,
          description: h.description,
          enabled:     h.enabled,
          priority:    h.priority,
          tags:        h.tags ?? [],
        })),
        total: hooks.length,
        // Static registry kept for reference
        allEventTypes: HOOK_REGISTRY.map(h => h.type),
      };
    },
    category: 'hooks',
    tags: ['hooks', 'list'],
    cacheable: true,
    cacheTTL: 10_000,
  },
];
