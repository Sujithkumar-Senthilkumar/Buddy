/**
 * Buddy Providers — Public API (Phase 11)
 *
 * Single import point for all Phase 11 consumers.
 *
 * Primary usage patterns:
 *
 *   ── Agent runner (Phase 4 / Phase 11 wiring) ─────────────────────────────
 *   import { createProvider } from '../providers/index.js'
 *   const provider = createProvider()
 *   const response = await provider.complete({ task, system, context, taskType })
 *
 *   ── System tools (health + cost) ─────────────────────────────────────────
 *   import { getProviderManager } from '../providers/index.js'
 *   const status = await getProviderManager().getHealthStatus()
 *   const cost   = getProviderManager().getTotalCostUsd()
 *
 *   ── Custom init (e.g. Phase 14 extension with user config) ───────────────
 *   import { initProviderManager } from '../providers/index.js'
 *   initProviderManager([{ name: 'copilot', type: 'openai', ... }])
 *
 *   ── Token optimizer (agent-runner context trimming) ───────────────────────
 *   import { getTokenOptimizer } from '../providers/index.js'
 *   const ctx = getTokenOptimizer().trimContext(sonaCtx, 2048)
 */

export { ProviderManager, createProviderManager } from './provider-manager.js';
export { OpenAIProvider }                          from './openai-provider.js';
export { OllamaProvider }                          from './ollama-provider.js';
export { MultiModelRouter, createMultiModelRouter } from './multi-model-router.js';
export { TokenOptimizer, createTokenOptimizer }    from './token-optimizer.js';
export { BaseProvider, CircuitBreaker }            from './base-provider.js';
export type { CircuitState }                       from './base-provider.js';

export type {
  ProviderType,
  ProviderConfig,
  CompletionRequest,
  CompletionResponse,
  ProviderHealth,
  TaskType,
  LLMTool,
  ToolCall,
  Message,
} from './types.js';

export {
  DEFAULT_PROVIDERS,
  MODEL_COST_PER_1K,
  AGENT_TASK_TYPE_MAP,
} from './types.js';

// ============================================================================
// Singleton — ProviderManager
// ============================================================================

import { ProviderManager } from './provider-manager.js';
import { TokenOptimizer }  from './token-optimizer.js';
import type { ProviderConfig } from './types.js';
import { DEFAULT_PROVIDERS } from './types.js';

let _manager: ProviderManager | null = null;
let _optimizer: TokenOptimizer | null = null;

/**
 * Returns the global ProviderManager singleton.
 * Created with DEFAULT_PROVIDERS on first call if not yet initialised.
 */
export function getProviderManager(): ProviderManager {
  if (!_manager) _manager = new ProviderManager(DEFAULT_PROVIDERS);
  return _manager;
}

/**
 * Initialise the singleton with custom provider configs.
 * Must be called BEFORE getProviderManager() if non-default config is needed.
 * Throws if already initialised (call resetProviderManager() in tests).
 */
export function initProviderManager(configs: ProviderConfig[]): ProviderManager {
  if (_manager) throw new Error('ProviderManager already initialised. Call resetProviderManager() first.');
  _manager = new ProviderManager(configs);
  return _manager;
}

/** Reset singleton (for testing) */
export function resetProviderManager(): void {
  _manager = null;
}

/**
 * Returns the global TokenOptimizer singleton.
 */
export function getTokenOptimizer(): TokenOptimizer {
  if (!_optimizer) _optimizer = new TokenOptimizer();
  return _optimizer;
}

/**
 * Factory for use by agent-runner and other per-task callers.
 * Returns the global ProviderManager (all providers + failover included).
 * The optional `_name` argument is accepted for compatibility with the
 * agent-runner stub pattern but currently ignored — the singleton handles
 * all routing internally via MultiModelRouter.
 */
export function createProvider(_name?: string): ProviderManager {
  return getProviderManager();
}
