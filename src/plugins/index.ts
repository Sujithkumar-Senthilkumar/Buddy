/**
 * Buddy Plugins — Public API (Phase 12)
 *
 * Single import point for all Phase 12 consumers:
 *
 *   import { createPluginSystem, getPluginRegistry } from '../plugins/index.js'
 *
 * ── createPluginSystem(context) ──────────────────────────────────────────────
 *   The primary entry point. Creates a wired PluginRegistry + PluginSecurity +
 *   PluginLoader from a single PluginContext. Returns a PluginSystem object with:
 *     loader   — load/unload/reload plugins
 *     registry — query loaded plugins
 *     security — validate manifests / check permissions
 *
 * ── Singleton helpers ────────────────────────────────────────────────────────
 *   getPluginRegistry() — registry singleton (shared across callers)
 *   resetPluginRegistry() — reset for testing
 *
 * ── SDK re-exports ───────────────────────────────────────────────────────────
 *   definePlugin / defineTool / defineAgent / defineHook
 *   — convenience for plugin authors who import from this module
 *
 * Used by:
 *   src/tools/system-tools.ts  (plugin/list via system status)
 *   src/mcp/server-entry.ts    (auto-load plugins from .buddy/plugins/)
 *   Phase 14 VS Code extension (load user-installed plugins)
 */

// ── Core classes ──────────────────────────────────────────────────────────
export { PluginRegistry, createPluginRegistry, getPluginRegistry, resetPluginRegistry } from './plugin-registry.js';
export { PluginLoader, createPluginLoader } from './plugin-loader.js';
export { PluginSecurity, createPluginSecurity } from './plugin-security.js';

// ── SDK helpers ───────────────────────────────────────────────────────────
export { definePlugin, defineTool, defineAgent, defineHook } from './plugin-sdk.js';

// ── Types ─────────────────────────────────────────────────────────────────
export type {
  BuddyPlugin,
  PluginContext,
  PluginManifest,
  PluginPermission,
  HookDefinition,
  IMCPServer,
  LoadedPlugin,
  PluginStatus,
  ValidationResult,
} from './types.js';

export { ALL_PLUGIN_PERMISSIONS } from './types.js';

// ============================================================================
// PluginSystem — convenience factory
// ============================================================================

import { createPluginRegistry as _createRegistry } from './plugin-registry.js';
import { createPluginSecurity as _createSecurity } from './plugin-security.js';
import { createPluginLoader as _createLoader }     from './plugin-loader.js';
import type { PluginContext } from './types.js';
import type { PluginRegistry } from './plugin-registry.js';
import type { PluginLoader }   from './plugin-loader.js';
import type { PluginSecurity } from './plugin-security.js';

export interface PluginSystem {
  registry: PluginRegistry;
  loader:   PluginLoader;
  security: PluginSecurity;
}

/**
 * Create a fully-wired plugin system from a PluginContext.
 *
 * @example
 * const system = createPluginSystem({
 *   mcpServer:     myMcpServer,
 *   agentManager:  getAgentManager(),
 *   memoryBackend: getHybridBackend(),
 *   hookRegistry:  getHookRegistry(),
 *   logger:        createConsoleLogger('info'),
 * })
 *
 * await system.loader.loadFromPath('./plugins/my-plugin/index.js')
 * console.log(system.registry.list())
 */
export function createPluginSystem(context: PluginContext): PluginSystem {
  const registry = _createRegistry();
  const security = _createSecurity();
  const loader   = _createLoader(registry, security, context);
  return { registry, loader, security };
}
