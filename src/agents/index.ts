/**
 * Buddy Agents — Public Index
 *
 * Exports a lazy singleton AgentManager used by:
 *   - src/tools/agent-tools.ts  (MCP agent/* tools)
 *   - src/swarm/               (Phase 5 Swarm Coordinator)
 *
 * The singleton is created on first call to getAgentManager().
 * Pass AgentManagerOptions to configure it before first use via
 * initAgentManager(), or let it use defaults.
 */

import { AgentManager, createAgentManager, type AgentManagerOptions } from './agent-manager.js';

export type { AgentManagerOptions } from './agent-manager.js';

// ============================================================================
// Singleton
// ============================================================================

let _instance: AgentManager | null = null;

/**
 * Initialise the singleton with custom options.
 * Must be called before getAgentManager() if non-default options are needed.
 * Throws if the singleton is already initialised.
 */
export function initAgentManager(options: AgentManagerOptions): AgentManager {
  if (_instance) throw new Error('AgentManager already initialised');
  _instance = createAgentManager(options);
  return _instance;
}

/**
 * Return the singleton AgentManager, creating it with defaults if needed.
 */
export function getAgentManager(): AgentManager {
  if (!_instance) _instance = createAgentManager();
  return _instance;
}

/**
 * Reset the singleton (testing only).
 */
export async function resetAgentManager(): Promise<void> {
  if (_instance) {
    await _instance.terminateAll();
    _instance = null;
  }
}

// ============================================================================
// Re-exports for downstream consumers
// ============================================================================

export { AgentManager, createAgentManager }          from './agent-manager.js';
export { AgentPool, createAgentPool }                from './agent-pool.js';
export { AgentLifecycle, createAgentLifecycle }      from './agent-lifecycle.js';
export { AgentProcess, createAgentProcess }          from './agent-process.js';
export { AGENT_DEFINITIONS, getAgentDefinition,
         getSystemPrompt, getDefaultRole }           from './types/index.js';

export type {
  AgentType,
  AgentStatus,
  AgentRole,
  AgentConfig,
  AgentState,
  AgentMessage,
  AgentTaskPayload,
  AgentResultPayload,
  AgentErrorPayload,
  AgentMetrics,
  SpawnOptions,
  AgentDefinition,
}                                                    from './types.js';
