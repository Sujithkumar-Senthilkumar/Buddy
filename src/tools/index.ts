/**
 * Buddy MCP Tools — Index
 *
 * Aggregates all 11 tool groups into a single export.
 *
 * Usage:
 *   import { getAllTools, registerAllTools } from '../tools/index.js';
 *   registerAllTools(server);
 */

import { agentTools }      from './agent-tools.js';
import { swarmTools }      from './swarm-tools.js';
import { memoryTools }     from './memory-tools.js';
import { configTools }     from './config-tools.js';
import { hooksTools }      from './hooks-tools.js';
import { taskTools }       from './task-tools.js';
import { systemTools }     from './system-tools.js';
import { sessionTools }    from './session-tools.js';
import { workerTools }     from './worker-tools.js';
import { sonaTools }       from './sona-tools.js';
import { federationTools } from './federation-tools.js';
import type { MCPTool }    from '../mcp/types.js';

// ============================================================================
// Aggregate
// ============================================================================

/**
 * Returns every Phase 2 MCP tool across all 11 groups.
 *
 * Note: system/info, system/health, system/metrics are registered as MCPServer
 * built-ins (MCPServer.registerBuiltinTools). This list adds system/status.
 */
export function getAllTools(): MCPTool[] {
  return [
    ...agentTools,       // agent/spawn, agent/list, agent/terminate, agent/status
    ...swarmTools,       // swarm/init, swarm/status, swarm/scale
    ...memoryTools,      // memory/store, memory/search, memory/list, memory/delete
    ...configTools,      // config/load, config/save, config/validate
    ...hooksTools,       // hooks/pre-edit, hooks/post-edit, hooks/pre-command, hooks/post-command, hooks/route, hooks/explain, hooks/metrics, hooks/list
    ...taskTools,        // tasks/create, tasks/list, tasks/status, tasks/cancel, tasks/assign, tasks/update, tasks/dependencies, tasks/results
    ...systemTools,      // system/status
    ...sessionTools,     // session/save, session/restore, session/list
    ...workerTools,      // worker/dispatch, worker/status, worker/cancel, worker/triggers, worker/detect-triggers, worker/results, worker/stats
    ...sonaTools,        // sona/trajectory/begin, sona/trajectory/step, sona/trajectory/context, sona/trajectory/end, sona/trajectory/list, sona/pattern/find, sona/lora/apply-micro, sona/force-learn, sona/stats, sona/enabled
    ...federationTools,  // federation/status, federation/spawn-ephemeral, federation/terminate-ephemeral, federation/list-ephemeral, federation/register-swarm, federation/broadcast, federation/propose, federation/vote
  ];
}

// ============================================================================
// Registration helper
// ============================================================================

export interface ToolRegistrationSummary {
  registered: number;
  failed: string[];
  groups: Record<string, number>;
}

/**
 * Register all Phase 2 tools on an MCPServer instance.
 * Logs a summary of how many tools were registered per group.
 */
export function registerAllTools(server: {
  registerTools: (tools: MCPTool[]) => { registered: number; failed: string[] };
}): ToolRegistrationSummary {
  const groups: Record<string, MCPTool[]> = {
    agent:      agentTools,
    swarm:      swarmTools,
    memory:     memoryTools,
    config:     configTools,
    hooks:      hooksTools,
    tasks:      taskTools,
    system:     systemTools,
    session:    sessionTools,
    worker:     workerTools,
    sona:       sonaTools,
    federation: federationTools,
  };

  const summary: ToolRegistrationSummary = {
    registered: 0,
    failed:     [],
    groups:     {},
  };

  for (const [groupName, tools] of Object.entries(groups)) {
    const result = server.registerTools(tools);
    summary.registered       += result.registered;
    summary.failed.push(...result.failed);
    summary.groups[groupName] = result.registered;
  }

  return summary;
}

// Named re-exports so callers can import individual groups directly
export {
  agentTools,
  swarmTools,
  memoryTools,
  configTools,
  hooksTools,
  taskTools,
  systemTools,
  sessionTools,
  workerTools,
  sonaTools,
  federationTools,
};
