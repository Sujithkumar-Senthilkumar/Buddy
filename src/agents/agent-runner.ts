/**
 * Buddy Agent Runner — Child Process Entry Point
 *
 * This script runs INSIDE a forked child process.
 * It is spawned by AgentProcess (agent-process.ts) via child_process.fork().
 *
 * Arguments (process.argv):
 *   [2] agentId   — unique agent ID
 *   [3] agentType — 'coder' | 'tester' | ... etc.
 *   [4] namespace — memory namespace (optional, '' if not set)
 *
 * IPC Message Protocol (process.send / process.on('message')):
 *   Parent → Child:  AgentMessage { type: 'task' | 'terminate', ... }
 *   Child  → Parent: AgentMessage { type: 'result' | 'error' | 'status', ... }
 *
 * Phase 11 Note:
 *   The executeTask() function below is a STUB. When Phase 11 (Providers)
 *   is built, replace the stub body with a real LLM provider call:
 *     const provider = createProvider(process.env.BUDDY_PROVIDER ?? 'copilot')
 *     const result = await provider.complete({ system, messages, maxTokens })
 */

import { getSystemPrompt, getAgentDefinition } from './types/index.js';
import { getSonaManager } from '../intelligence/index.js';
import type {
  AgentType,
  AgentMessage,
  AgentTaskPayload,
  AgentResultPayload,
  AgentErrorPayload,
  AgentStatusPayload,
} from './types.js';

// ============================================================================
// Bootstrap
// ============================================================================

const agentId   = process.argv[2] ?? 'unknown';
const agentType = (process.argv[3] ?? 'coder') as AgentType;
const namespace = process.argv[4] ?? '';

// Validate type early — crash fast with a readable error
const VALID_TYPES: AgentType[] = [
  'coder', 'tester', 'reviewer', 'architect',
  'security', 'devops', 'researcher', 'docs',
  'frontend', 'backend',
];

if (!VALID_TYPES.includes(agentType)) {
  process.stderr.write(`[agent-runner] Unknown agent type: "${agentType}"\n`);
  process.exit(1);
}

const definition = getAgentDefinition(agentType);

// ============================================================================
// Helpers
// ============================================================================

function send(msg: AgentMessage): void {
  process.send?.(msg);
}

function now(): string {
  return new Date().toISOString();
}

function makeMsg<T>(type: AgentMessage['type'], payload: T): AgentMessage {
  return { type, agentId, payload, timestamp: now() };
}

// ============================================================================
// Task Execution
// ============================================================================

/**
 * Execute a task for this agent type.
 *
 * STUB — returns a structured placeholder response.
 * Phase 11 replaces this with a real LLM provider call.
 *
 * The stub is intentionally informative so developers can see:
 * - which agent type handled it
 * - the system prompt that will be used
 * - the capabilities available
 */
async function executeTask(payload: AgentTaskPayload): Promise<AgentResultPayload> {
  const startMs = Date.now();
  const systemPrompt = getSystemPrompt(agentType);

  // ---- Phase 11 injection point ----
  // Replace the block below with:
  //
  //   const provider = createProvider(process.env.BUDDY_PROVIDER ?? 'copilot')
  //   const sonaCtx  = await getSonaManager().getContext(payload.description)
  //   const response = await provider.complete({
  //     system:    systemPrompt,
  //     context:   sonaCtx,          // ← Phase 8 SONA patterns injected here
  //     messages:  [{ role: 'user', content: payload.description }],
  //     maxTokens: payload.maxTokens ?? 4096,
  //   })
  //   return {
  //     taskId:     payload.taskId,
  //     result:     response.content,
  //     tokensUsed: response.usage.total,
  //     durationMs: Date.now() - startMs,
  //   }
  // ----------------------------------

  // Simulate minimal async processing time
  await new Promise(resolve => setTimeout(resolve, 10));

  const capsList = definition.capabilities.map(c => `  • ${c}`).join('\n');

  const result = [
    `[${agentType.toUpperCase()} AGENT — ${agentId}]`,
    ``,
    `Task received: "${payload.description}"`,
    namespace ? `Namespace: ${namespace}` : '',
    ``,
    `Agent role: ${definition.role}`,
    `Capabilities:`,
    capsList,
    ``,
    `System prompt loaded (${systemPrompt.length} chars).`,
    ``,
    `⚠️  LLM provider not yet connected (wired in Phase 11).`,
    `    This is a Phase 4 stub response confirming the agent pipeline works.`,
  ].filter(Boolean).join('\n');

  return {
    taskId:     payload.taskId,
    result,
    tokensUsed: 0,
    durationMs: Date.now() - startMs,
  };
}

// ============================================================================
// IPC Message Handler
// ============================================================================

process.on('message', async (raw: unknown) => {
  const msg = raw as AgentMessage;
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'terminate') {
    send(makeMsg<AgentStatusPayload>('status', { status: 'terminated' }));
    process.exit(0);
  }

  if (msg.type === 'task') {
    const payload = msg.payload as AgentTaskPayload;

    // ---- Phase 8: SONA trajectory recording ----
    const sona         = getSonaManager();
    const trajectoryId = sona.beginTrajectory(agentId, agentType, {
      taskId:      payload.taskId,
      description: payload.description,
      namespace,
    });

    // Inject relevant past patterns as context hint
    const sonaContext = await sona.getContext(payload.description);
    if (sonaContext) {
      sona.recordStep(trajectoryId, `SONA context injected (${sonaContext.length} chars)`, { reward: 0.1 });
    }
    // --------------------------------------------

    try {
      sona.recordStep(trajectoryId, `starting task: ${payload.description}`, { reward: 0.0 });

      const resultPayload = await executeTask(payload);

      sona.recordStep(trajectoryId, 'task completed', { reward: 0.8 });
      await sona.endTrajectory(trajectoryId, 'success');

      send(makeMsg<AgentResultPayload>('result', resultPayload));
    } catch (err) {
      sona.recordStep(trajectoryId, `error: ${err instanceof Error ? err.message : String(err)}`, { reward: -0.5 });
      await sona.endTrajectory(trajectoryId, 'failure');

      const errPayload: AgentErrorPayload = {
        taskId:  payload.taskId,
        message: err instanceof Error ? err.message : String(err),
        code:    'EXECUTION_ERROR',
      };
      send(makeMsg<AgentErrorPayload>('error', errPayload));
    }
  }
});

// ============================================================================
// Startup — signal ready to parent
// ============================================================================

send(makeMsg<AgentStatusPayload>('status', { status: 'idle' }));

// Keep the process alive waiting for IPC messages
process.on('disconnect', () => process.exit(0));
