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
import { createProvider, getTokenOptimizer, AGENT_TASK_TYPE_MAP } from '../providers/index.js';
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
 * Phase 11: calls the real ProviderManager (Copilot → Ollama failover).
 *   - System prompt loaded from agent type definition
 *   - SONA context injected as memory context (Phase 8)
 *   - TaskType mapped from agent type for MultiModelRouter model selection
 *   - Token optimizer trims SONA context to fit within budget
 */
async function executeTask(payload: AgentTaskPayload): Promise<AgentResultPayload> {
  const startMs      = Date.now();
  const systemPrompt = getSystemPrompt(agentType);
  const provider     = createProvider(process.env.BUDDY_PROVIDER);
  const optimizer    = getTokenOptimizer();
  const taskType     = AGENT_TASK_TYPE_MAP[agentType];  // e.g. 'coder' → 'code'

  // Retrieve SONA patterns as context (Phase 8)
  const rawContext = await getSonaManager().getContext(payload.description);

  // Trim SONA context to leave enough room for system prompt + task + response
  const contextBudget = optimizer.computeContextBudget({
    modelMaxTokens:     payload.maxTokens ?? 4096,
    systemPromptTokens: optimizer.estimateTokens(systemPrompt),
    taskTokens:         optimizer.estimateTokens(payload.description),
    responseHeadroom:   1024,
  });
  const safeContext = rawContext
    ? optimizer.trimContext(rawContext, contextBudget)
    : undefined;

  const response = await provider.complete({
    system:        systemPrompt,
    context:       safeContext,
    task:          payload.description,
    taskType,
    maxTokens:     payload.maxTokens ?? 4096,
  });

  return {
    taskId:     payload.taskId,
    result:     response.content,
    tokensUsed: response.tokensUsed.total,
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
