/**
 * Buddy Agent Types — Index
 *
 * Aggregates all 10 agent definitions and exposes a lookup by AgentType.
 */

import { coderDefinition }        from './coder.js';
import { testerDefinition }       from './tester.js';
import { reviewerDefinition }     from './reviewer.js';
import { architectDefinition }    from './architect.js';
import { securityDefinition }     from './security.js';
import { devopsDefinition }       from './devops.js';
import { researcherDefinition }   from './researcher.js';
import { docsDefinition }         from './docs.js';
import { frontendDefinition }     from './frontend.js';
import { backendDefinition }      from './backend.js';
import { orchestratorDefinition } from './orchestrator.js';
import type { AgentType, AgentDefinition } from '../types.js';

// ============================================================================
// Definition Map
// ============================================================================

export const AGENT_DEFINITIONS: Record<AgentType, AgentDefinition> = {
  coder:        coderDefinition,
  tester:       testerDefinition,
  reviewer:     reviewerDefinition,
  architect:    architectDefinition,
  security:     securityDefinition,
  devops:       devopsDefinition,
  researcher:   researcherDefinition,
  docs:         docsDefinition,
  frontend:     frontendDefinition,
  backend:      backendDefinition,
  orchestrator: orchestratorDefinition,
};

// ============================================================================
// Lookup Helpers
// ============================================================================

/**
 * Get the full definition (system prompt + capabilities + role) for an agent type.
 */
export function getAgentDefinition(type: AgentType): AgentDefinition {
  return AGENT_DEFINITIONS[type];
}

/**
 * Get only the system prompt for an agent type.
 * Used by agent-runner.ts in the child process.
 */
export function getSystemPrompt(type: AgentType): string {
  return AGENT_DEFINITIONS[type].systemPrompt;
}

/**
 * Get the default role for an agent type.
 */
export function getDefaultRole(type: AgentType): import('../types.js').AgentRole {
  return AGENT_DEFINITIONS[type].role;
}

// Named re-exports for consumers that want a specific definition
export {
  coderDefinition,
  testerDefinition,
  reviewerDefinition,
  architectDefinition,
  securityDefinition,
  devopsDefinition,
  researcherDefinition,
  docsDefinition,
  frontendDefinition,
  backendDefinition,
  orchestratorDefinition,
};
