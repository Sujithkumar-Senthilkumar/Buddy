/**
 * Buddy VS Code Extension — @buddy Chat Participant (Phase 14)
 *
 * Registers the `@buddy` Copilot Chat Participant.
 *
 * Plain text (no slash command):
 *   Automatically runs through SPARC orchestration — just describe what you
 *   want to build and Buddy drives it through all 5 phases automatically:
 *     Phase 1 — Specification  (researcher)
 *     Phase 2 — Pseudocode     (architect)
 *     Phase 3 — Architecture   (architect)
 *     Phase 4 — Refinement     (coder + tester + security — parallel)
 *     Phase 5 — Completion     (reviewer)
 *
 * Slash commands:
 *   /sparc    — explicitly run SPARC on a task (same as plain text)
 *   /status   — show agent + swarm status
 *   /memory   — search memory
 *   /spawn    — spawn a specific agent type
 *   /swarm    — init a swarm manually
 *   /health   — show system health
 */

import * as vscode from 'vscode';
import { getSparcOrchestrator } from '../intelligence/sparc-orchestrator.js';
import type { MCPClient } from './mcp-client.js';
import type {
  AgentType,
  AgentInfo,
  SwarmInfo,
  MemoryItem,
} from './types.js';

// ============================================================================
// Registration
// ============================================================================

export function registerChatParticipant(
  context: vscode.ExtensionContext,
  mcpClient: MCPClient,
): void {
  const participant = vscode.chat.createChatParticipant(
    'buddy.agent',
    async (
      request: vscode.ChatRequest,
      _chatContext: vscode.ChatContext,
      stream:  vscode.ChatResponseStream,
      token:   vscode.CancellationToken,
    ): Promise<vscode.ChatResult | void> => {

      if (token.isCancellationRequested) return;

      const cmd = request.command;
      if (cmd) {
        return handleSlashCommand(cmd, request.prompt, mcpClient, stream, token);
      }

      return handleTask(request.prompt, mcpClient, stream, token);
    },
  );

  participant.iconPath = vscode.Uri.joinPath(context.extensionUri, 'assets', 'buddy-icon.svg');

  participant.followupProvider = {
    provideFollowups(
      _result: vscode.ChatResult,
      _context: vscode.ChatContext,
      _token: vscode.CancellationToken,
    ): vscode.ChatFollowup[] {
      return [
        { prompt: '/status', label: 'Agent Status',  command: 'status' },
        { prompt: '/memory', label: 'Search Memory', command: 'memory' },
        { prompt: '/health', label: 'System Health', command: 'health' },
      ];
    },
  };

  context.subscriptions.push(participant);
}

// ============================================================================
// Main task handler — SPARC orchestration
// ============================================================================

async function handleTask(
  userMessage: string,
  _mcpClient: MCPClient,
  stream: vscode.ChatResponseStream,
  token: vscode.CancellationToken,
): Promise<vscode.ChatResult | void> {

  if (!userMessage.trim()) {
    stream.markdown(
      'Please describe a task for Buddy to work on.\n\n' +
      '**Example:** `@buddy build a C# ASP.NET Core JWT auth REST API`\n\n' +
      'Buddy will automatically run the full SPARC pipeline:\n' +
      '1. **Specification** — requirements & acceptance criteria\n' +
      '2. **Pseudocode** — algorithm design\n' +
      '3. **Architecture** — module structure & API contracts\n' +
      '4. **Refinement** — code + tests + security (parallel)\n' +
      '5. **Completion** — validation & docs\n',
    );
    return;
  }

  return runSparc(userMessage, stream, token);
}

// ============================================================================
// SPARC runner — shared by handleTask and /sparc command
// ============================================================================

async function runSparc(
  task: string,
  stream: vscode.ChatResponseStream,
  token: vscode.CancellationToken,
): Promise<vscode.ChatResult | void> {

  const namespace = `sparc-${Date.now().toString(36)}`;

  stream.markdown(`## Buddy — SPARC Orchestration\n\n`);
  stream.markdown(`**Task:** ${task}\n\n`);
  stream.markdown(
    `**Pipeline:** Specification → Pseudocode → Architecture → Refinement → Completion\n`,
  );
  stream.markdown(`**Namespace:** \`${namespace}\`\n\n---\n\n`);

  try {
    const orchestrator = getSparcOrchestrator();

    for await (const event of orchestrator.run(task, namespace)) {
      if (token.isCancellationRequested) {
        stream.markdown('\n*Task cancelled.*');
        return;
      }

      switch (event.type) {
        case 'phase-start':
          stream.progress(
            `Phase ${event.phase} — ${event.phaseName}: ${event.agents?.join(', ')}...`,
          );
          stream.markdown(
            `\n### Phase ${event.phase} — ${event.phaseName}\n` +
            `_Agents: ${event.agents?.join(', ')}_\n\n`,
          );
          break;

        case 'phase-progress':
          stream.progress(event.message.replace(/\*\*/g, ''));
          break;

        case 'phase-result':
          if (event.artifact?.trim()) {
            stream.markdown(`${event.artifact}\n\n`);
          }
          break;

        case 'gate-pass':
          stream.markdown(`> ✅ **Gate ${event.phase} passed** — ${event.phaseName}\n\n`);
          break;

        case 'gate-fail':
          stream.markdown(`> ⚠️ **Gate ${event.phase} issue** — ${event.message}\n\n`);
          break;

        case 'complete':
          stream.markdown(`\n---\n\n${event.message}\n`);
          break;

        case 'error':
          stream.markdown(`\n**Error in Phase ${event.phase}:** ${event.message}\n`);
          break;
      }
    }

    const shortTask = task.split(' ').slice(0, 4).join(' ');
    stream.markdown(
      `\n---\n_Use \`@buddy /memory ${shortTask}\` to retrieve stored artifacts._`,
    );

    return { metadata: { namespace } };

  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    stream.markdown(
      `**Buddy Error:** ${msg}\n\nMake sure the MCP server is running (\`Buddy: Start MCP Server\`).`,
    );
  }
}

// ============================================================================
// Slash command handlers
// ============================================================================

async function handleSlashCommand(
  command: string,
  prompt: string,
  mcpClient: MCPClient,
  stream: vscode.ChatResponseStream,
  token: vscode.CancellationToken,
): Promise<vscode.ChatResult | void> {

  // /sparc does not need MCP — runs SPARC orchestrator directly
  if (command === 'sparc') {
    const task = prompt.trim();
    if (!task) {
      stream.markdown(
        '**Usage:** `@buddy /sparc <task description>`\n\n' +
        '**Example:** `@buddy /sparc build a C# JWT auth REST API`',
      );
      return;
    }
    return runSparc(task, stream, token);
  }

  if (mcpClient.status !== 'ready') {
    stream.markdown('**Buddy MCP server is not running.**');
    return;
  }

  switch (command) {

    // ── /status ─────────────────────────────────────────────────────────────
    case 'status': {
      stream.progress('Fetching agent and swarm status...');
      const [agentResult, swarmListResult] = await Promise.all([
        mcpClient.tool('agent/list', {}) as Promise<{ agents?: AgentInfo[] }>,
        mcpClient.tool('swarm/status', {}) as Promise<{
          swarms?: SwarmInfo[]; total?: number; running?: number;
        }>,
      ]);

      stream.markdown(`## Buddy — Agent Status\n\n`);
      const agents = agentResult?.agents ?? [];
      if (agents.length === 0) {
        stream.markdown('_No active agents._\n');
      } else {
        stream.markdown('| Agent ID | Type | Status | Task |\n|---|---|---|---|\n');
        for (const a of agents) {
          stream.markdown(
            `| \`${a.id.slice(0, 8)}\` | ${a.type} | ${a.status} | ${a.currentTask?.slice(0, 40) ?? '—'} |\n`,
          );
        }
      }

      const swarms = swarmListResult?.swarms ?? [];
      if (swarms.length === 0) {
        stream.markdown('\n_No active swarm._\n');
      } else {
        stream.markdown(
          `\n**Swarms (${swarmListResult?.running ?? 0} running / ` +
          `${swarmListResult?.total ?? 0} total)**\n\n`,
        );
        stream.markdown('| Swarm ID | Topology | Status | Agents |\n|---|---|---|---|\n');
        for (const s of swarms) {
          stream.markdown(
            `| \`${s.swarmId?.slice(0, 8) ?? '?'}\` | ${s.topology} | ${s.status} | ${s.agentCount} |\n`,
          );
        }
      }
      break;
    }

    // ── /memory ─────────────────────────────────────────────────────────────
    case 'memory': {
      const query = prompt.trim() || 'recent work';
      stream.progress(`Searching memory: "${query}"...`);

      const result = await mcpClient.tool('memory/search', {
        query, topK: 5, threshold: 0.5,
      }) as { results?: MemoryItem[] };

      stream.markdown(`## Buddy — Memory Search: "${query}"\n\n`);
      const items = (result?.results ?? []).filter(m => m.content?.trim());
      if (items.length === 0) {
        stream.markdown('_No matching memories found._\n');
      } else {
        for (const m of items) {
          const sim = m.similarity != null ? ` _(${Math.round(m.similarity * 100)}%)_` : '';
          const ns  = m.namespace ? ` \`${m.namespace}\`` : '';
          stream.markdown(
            `**[${m.type ?? 'memory'}]**${sim}${ns}\n> ${m.content.slice(0, 300)}\n\n`,
          );
        }
      }
      break;
    }

    // ── /spawn ──────────────────────────────────────────────────────────────
    case 'spawn': {
      const parts     = prompt.trim().split(/\s+/);
      const agentType = (parts[0] as AgentType) || 'coder';
      const task      = parts.slice(1).join(' ') || 'Awaiting task';

      stream.progress(`Spawning ${agentType} agent...`);
      const result = await mcpClient.tool('agent/spawn', {
        agentType, task,
      }) as { id: string; type: string };
      stream.markdown(`**Spawned:** \`${result.type}\` agent · ID \`${result.id}\``);
      break;
    }

    // ── /swarm ──────────────────────────────────────────────────────────────
    case 'swarm': {
      const TOPOLOGIES: SwarmTopology[] = [
        'hierarchical', 'mesh', 'adaptive', 'collective', 'hierarchical-mesh',
      ];
      const parts           = prompt.trim().split(/\s+/);
      const firstIsTopology = TOPOLOGIES.includes(parts[0] as SwarmTopology);
      const topology: SwarmTopology = firstIsTopology
        ? (parts[0] as SwarmTopology)
        : 'hierarchical';
      const task = firstIsTopology ? parts.slice(1).join(' ') : parts.join(' ');

      stream.progress(`Initialising ${topology} swarm...`);
      const result = await mcpClient.tool('swarm/init', {
        topology, maxAgents: 5, config: { consensusMechanism: 'majority' },
      }) as SwarmInfo;
      stream.markdown(`**Swarm initialised:** \`${result.swarmId}\` (${result.topology})\n\n`);

      if (task) {
        stream.progress('Routing task to swarm agents...');
        const taskRaw = await mcpClient.tool('tasks/create', {
          description: task, type: 'code', priority: 'normal',
        }) as { id: string; routeResult?: { agents?: string[] } };

        const swarmAgents = (taskRaw.routeResult?.agents ?? ['coder']) as AgentType[];
        for (const agentType of swarmAgents) {
          if (token.isCancellationRequested) break;
          stream.progress(`Spawning ${agentType} agent...`);
          await mcpClient.tool('agent/spawn', {
            agentType, task, namespace: taskRaw.id,
          });
        }
        stream.markdown(
          `**Task queued** across ${swarmAgents.length} agents. Use \`/status\` to monitor.\n`,
        );
      }
      break;
    }

    // ── /health ─────────────────────────────────────────────────────────────
    case 'health': {
      stream.progress('Checking system health...');
      const health    = await mcpClient.tool('system/health', {}) as Record<string, unknown>;
      const ok        = health.status === 'ok';
      const uptimeSec = Math.floor(
        (typeof health.uptime === 'number' ? health.uptime : 0) / 1000,
      );
      stream.markdown(
        `## Buddy — System Health\n\n${ok ? '✅' : '⚠️'} **${ok ? 'Healthy' : 'Degraded'}**\n\n` +
        `- Registered tools: ${health.tools ?? '?'}\n` +
        `- Active sessions: ${health.sessions ?? '?'}\n` +
        `- Uptime: ${uptimeSec}s\n`,
      );
      break;
    }

    default:
      stream.markdown(
        `Unknown command: \`/${command}\`.\n\n` +
        'Available: `/sparc`, `/status`, `/memory`, `/spawn`, `/swarm`, `/health`',
      );
  }

  if (token.isCancellationRequested) {
    stream.markdown('*Cancelled.*');
  }
}

// ============================================================================
// Type alias
// ============================================================================

type SwarmTopology = import('./types.js').SwarmTopology;
