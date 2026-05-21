/**
 * Buddy VS Code Extension — @buddy Chat Participant (Phase 14)
 *
 * Registers the `@buddy` Copilot Chat Participant.
 * Users type "@buddy <task>" in the Copilot Chat panel and Buddy
 * routes it to the right agent(s), spawns a swarm if needed,
 * and streams the result back.
 *
 * Slash commands:
 *   /status   — show agent + swarm status
 *   /memory   — search memory
 *   /spawn    — spawn a specific agent type
 *   /swarm    — init a swarm manually
 *   /health   — show system health
 */

import * as vscode from 'vscode';
import type { MCPClient } from './mcp-client.js';
import type {
  RouteResult,
  AgentType,
  AgentInfo,
  SwarmInfo,
  MemoryItem,
  SystemHealth,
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

      // Route slash commands
      const cmd = request.command;
      if (cmd) {
        return handleSlashCommand(cmd, request.prompt, mcpClient, stream, token);
      }

      return handleTask(request.prompt, mcpClient, stream, token);
    },
  );

  // Icon + description shown in Chat UI
  participant.iconPath = vscode.Uri.joinPath(context.extensionUri, 'assets', 'buddy-icon.svg');

  // Follow-up suggestions after each response
  participant.followupProvider = {
    provideFollowups(
      _result: vscode.ChatResult,
      _context: vscode.ChatContext,
      _token: vscode.CancellationToken,
    ): vscode.ChatFollowup[] {
      return [
        { prompt: '/status',  label: 'Agent Status',  command: 'status'  },
        { prompt: '/memory',  label: 'Search Memory', command: 'memory'  },
        { prompt: '/health',  label: 'System Health', command: 'health'  },
      ];
    },
  };

  context.subscriptions.push(participant);
}

// ============================================================================
// Main task handler
// ============================================================================

async function handleTask(
  userMessage: string,
  mcpClient: MCPClient,
  stream: vscode.ChatResponseStream,
  token: vscode.CancellationToken,
): Promise<vscode.ChatResult | void> {

  if (!userMessage.trim()) {
    stream.markdown('Please describe a task for Buddy to work on.\n\n**Example:** `@buddy build a login feature with tests and security review`');
    return;
  }

  if (mcpClient.status !== 'ready') {
    stream.markdown('**Buddy MCP server is not running.** Use `Buddy: Start MCP Server` command to start it.');
    return;
  }

  try {
    // ── Step 1: Route the task ──────────────────────────────────────────────
    stream.progress('Buddy is analysing your task...');
    if (token.isCancellationRequested) return;

    const routeRaw = await mcpClient.tool('tasks/create', {
      description: userMessage,
      type: 'code',
      priority: 'normal',
    }) as RouteResult;

    const route = routeRaw as RouteResult;

    if (token.isCancellationRequested) return;

    // ── Step 2: Summarise the plan ──────────────────────────────────────────
    stream.markdown(`## Buddy — Task Plan\n\n`);
    stream.markdown(`**Task:** ${userMessage}\n\n`);
    stream.markdown(`**Agents:** ${route.agents.join(', ')}\n`);
    stream.markdown(`**Mode:** ${route.useSwarm ? `Swarm (${route.topology ?? 'hierarchical'})` : 'Single Agent'}\n`);
    stream.markdown(`**Confidence:** ${Math.round((route.confidence ?? 0) * 100)}%\n`);
    stream.markdown(`**Reason:** ${route.reason}\n\n`);

    // ── Step 3: Init swarm if needed ────────────────────────────────────────
    if (route.useSwarm && route.agents.length > 1) {
      stream.progress(`Initialising ${route.topology ?? 'hierarchical'} swarm with ${route.agents.length} agents...`);
      if (token.isCancellationRequested) return;

      await mcpClient.tool('swarm/init', {
        topology:  route.topology ?? 'hierarchical',
        maxAgents: route.agents.length + 1,
        config: { consensusMechanism: 'majority', autoScaling: false },
      });
    }

    // ── Step 4: Spawn agents ────────────────────────────────────────────────
    const agentIds: string[] = [];

    for (const agentType of route.agents) {
      if (token.isCancellationRequested) break;
      stream.progress(`Spawning ${agentType} agent...`);

      const agentResult = await mcpClient.tool('agent/spawn', {
        agentType,
        task:      userMessage,
        namespace: route.taskId,
      }) as { id: string };

      agentIds.push(agentResult.id);
    }

    if (token.isCancellationRequested) {
      stream.markdown('*Task cancelled.*');
      return;
    }

    // ── Step 5: Record SONA trajectory ─────────────────────────────────────
    const trajectoryResult = await mcpClient.tool('sona/trajectory/begin', {
      agentType: route.agents[0] ?? 'coder',
      context:   { task: userMessage, taskId: route.taskId },
    }) as { trajectoryId: string };

    // ── Step 6: Show spawned agents ─────────────────────────────────────────
    stream.markdown(`### Agents Running\n\n`);
    for (let i = 0; i < agentIds.length; i++) {
      stream.markdown(`- **${route.agents[i]}** agent \`${agentIds[i]}\` — working on task\n`);
    }

    stream.markdown(`\n> Agents are working in parallel. Use \`/status\` to check progress.\n\n`);

    // ── Step 7: Search memory for relevant past results ─────────────────────
    stream.progress('Checking memory for relevant past work...');

    const memResult = await mcpClient.tool('memory/search', {
      query:     userMessage,
      namespace: route.taskId,
      topK:      3,
      threshold: 0.6,
    }) as { results?: MemoryItem[] };

    if (memResult?.results && memResult.results.length > 0) {
      stream.markdown(`### Relevant Memory Found\n\n`);
      for (const mem of memResult.results.slice(0, 2)) {
        stream.markdown(`> **[${mem.type ?? 'memory'}]** ${mem.content.slice(0, 300)}${mem.content.length > 300 ? '...' : ''}\n\n`);
      }
    }

    // ── Step 8: Look for matching SONA patterns ─────────────────────────────
    const patternResult = await mcpClient.tool('sona/pattern/find', {
      query:     userMessage,
      topK:      2,
      threshold: 0.65,
    }) as { patterns?: Array<{ content: string; confidence: number }> };

    if (patternResult?.patterns && patternResult.patterns.length > 0) {
      stream.markdown(`### SONA — Learned Patterns Applied\n\n`);
      for (const pat of patternResult.patterns) {
        stream.markdown(`> _(${Math.round(pat.confidence * 100)}% confidence)_ ${pat.content.slice(0, 200)}\n\n`);
      }
    }

    // ── Step 9: End trajectory ──────────────────────────────────────────────
    await mcpClient.tool('sona/trajectory/end', {
      trajectoryId: trajectoryResult.trajectoryId,
      outcome:      'success',
      summary:      `Spawned ${agentIds.length} agents for: ${userMessage.slice(0, 100)}`,
    }).catch(() => { /* non-critical */ });

    stream.markdown(`\n---\n_Task ID: \`${route.taskId}\` — Use \`/status\` to monitor agents._`);

    return { metadata: { taskId: route.taskId, agents: agentIds } };

  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    stream.markdown(`**Buddy Error:** ${msg}\n\nMake sure the MCP server is running (\`Buddy: Start MCP Server\`).`);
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

  if (mcpClient.status !== 'ready') {
    stream.markdown('**Buddy MCP server is not running.**');
    return;
  }

  switch (command) {

    case 'status': {
      stream.progress('Fetching agent and swarm status...');
      const [agentResult, swarmResult] = await Promise.all([
        mcpClient.tool('agent/list', {}) as Promise<{ agents?: AgentInfo[] }>,
        mcpClient.tool('swarm/status', {}) as Promise<SwarmInfo | null>,
      ]);

      stream.markdown(`## Buddy — Agent Status\n\n`);

      const agents = agentResult?.agents ?? [];
      if (agents.length === 0) {
        stream.markdown('_No active agents._\n');
      } else {
        stream.markdown('| Agent ID | Type | Status | Task |\n|---|---|---|---|\n');
        for (const a of agents) {
          stream.markdown(`| \`${a.id.slice(0, 8)}\` | ${a.type} | ${a.status} | ${a.currentTask?.slice(0, 40) ?? '—'} |\n`);
        }
      }

      if (swarmResult) {
        stream.markdown(`\n**Swarm:** \`${swarmResult.swarmId?.slice(0, 8) ?? 'N/A'}\` — ${swarmResult.topology} / ${swarmResult.status} (${swarmResult.agentCount} agents, ${swarmResult.activeTasks} active tasks)\n`);
      } else {
        stream.markdown('\n_No active swarm._\n');
      }
      break;
    }

    case 'memory': {
      const query = prompt.trim() || 'recent work';
      stream.progress(`Searching memory: "${query}"...`);

      const result = await mcpClient.tool('memory/search', {
        query, topK: 5, threshold: 0.5,
      }) as { results?: MemoryItem[] };

      stream.markdown(`## Buddy — Memory Search: "${query}"\n\n`);
      const items = result?.results ?? [];
      if (items.length === 0) {
        stream.markdown('_No matching memories found._\n');
      } else {
        for (const m of items) {
          const sim = m.similarity != null ? ` _(${Math.round(m.similarity * 100)}%)_` : '';
          stream.markdown(`**[${m.type ?? 'memory'}]**${sim} — ${m.namespace ? `\`${m.namespace}\`` : ''}\n> ${m.content.slice(0, 300)}\n\n`);
        }
      }
      break;
    }

    case 'spawn': {
      const parts = prompt.trim().split(/\s+/);
      const agentType = (parts[0] as AgentType) || 'coder';
      const task = parts.slice(1).join(' ') || 'Awaiting task';

      stream.progress(`Spawning ${agentType} agent...`);
      const result = await mcpClient.tool('agent/spawn', { agentType, task }) as { id: string; type: string };
      stream.markdown(`**Spawned:** \`${result.type}\` agent with ID \`${result.id}\``);
      break;
    }

    case 'swarm': {
      const topology = (prompt.trim() || 'hierarchical') as SwarmTopology;
      stream.progress(`Initialising ${topology} swarm...`);
      const result = await mcpClient.tool('swarm/init', {
        topology, maxAgents: 5, config: { consensusMechanism: 'majority' },
      }) as SwarmInfo;
      stream.markdown(`**Swarm initialised:** \`${result.swarmId}\` (${result.topology})`);
      break;
    }

    case 'health': {
      stream.progress('Checking system health...');
      const health = await mcpClient.tool('system/health', {}) as SystemHealth;
      const icon = health.healthy ? '✅' : '⚠️';
      stream.markdown(`## Buddy — System Health\n\n${icon} **${health.healthy ? 'Healthy' : 'Degraded'}**\n\n`);
      stream.markdown(`- Registered tools: ${health.metrics.registeredTools}\n`);
      stream.markdown(`- Active sessions: ${health.metrics.activeSessions}\n`);
      stream.markdown(`- Total requests:  ${health.metrics.totalRequests}\n`);
      break;
    }

    default:
      stream.markdown(`Unknown command: \`/${command}\`. Available: \`/status\`, \`/memory\`, \`/spawn\`, \`/swarm\`, \`/health\``);
  }

  if (token.isCancellationRequested) {
    stream.markdown('*Cancelled.*');
  }
}

// ============================================================================
// SwarmTopology import alias
// ============================================================================

type SwarmTopology = import('./types.js').SwarmTopology;
