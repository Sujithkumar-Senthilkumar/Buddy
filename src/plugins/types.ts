/**
 * Buddy Plugins — Shared Types (Phase 12)
 *
 * All types used across the plugin system:
 *   PluginPermission  — declared capabilities a plugin needs
 *   PluginManifest    — plugin.json schema (optional, read from disk)
 *   HookDefinition    — what a plugin contributes as a hook (enabled defaults to true)
 *   BuddyPlugin       — the main interface every plugin implements
 *   IMCPServer        — minimal interface of MCPServer exposed to plugins
 *   PluginContext     — injected into onLoad(); scoped by PluginSecurity sandbox
 *   PluginStatus      — lifecycle state of a loaded plugin
 *   LoadedPlugin      — runtime entry in the PluginRegistry
 *   ValidationResult  — returned by PluginSecurity.validateManifest()
 *
 * Dependency notes (keeps this file import-free at runtime):
 *   - MCPTool, ILogger come from '../mcp/types.js'
 *   - AgentDefinition comes from '../agents/types.js'
 *   - AgentManager comes from '../agents/agent-manager.js'
 *   - HybridBackend comes from '../memory/hybrid-backend.js'
 *   - HookRegistry comes from '../hooks/hook-registry.js'
 *   - Hook comes from '../hooks/types.js'
 */

import type { MCPTool, ILogger } from '../mcp/types.js';
import type { AgentDefinition } from '../agents/types.js';
import type { AgentManager } from '../agents/agent-manager.js';
import type { HybridBackend } from '../memory/hybrid-backend.js';
import type { HookRegistry } from '../hooks/hook-registry.js';
import type { Hook } from '../hooks/types.js';

// ============================================================================
// Permissions
// ============================================================================

/**
 * All permissions a plugin can declare in its manifest.
 * PluginSecurity.createSandbox() enforces these at runtime.
 */
export type PluginPermission =
  | 'memory:read'         // call hybridBackend.query/hybridSearch/retrieve
  | 'memory:write'        // call hybridBackend.store/delete
  | 'agents:spawn'        // call agentManager.spawn()
  | 'agents:terminate'    // call agentManager.terminate()
  | 'tools:register'      // call mcpServer.registerTool/registerTools
  | 'hooks:register'      // call hookRegistry.register()
  | 'fs:read'             // read files from disk (enforced by plugin author)
  | 'fs:write'            // write files to disk (enforced by plugin author)
  | 'network:outbound';   // make outbound HTTP calls (enforced by plugin author)

export const ALL_PLUGIN_PERMISSIONS: PluginPermission[] = [
  'memory:read', 'memory:write',
  'agents:spawn', 'agents:terminate',
  'tools:register', 'hooks:register',
  'fs:read', 'fs:write',
  'network:outbound',
];

// ============================================================================
// Manifest (plugin.json)
// ============================================================================

/**
 * Shape of the optional plugin.json file co-located with a plugin's entry point.
 * When present it is validated by PluginSecurity.validateManifest() before the
 * plugin module is imported.
 */
export interface PluginManifest {
  /** Unique plugin identifier — kebab-case, e.g. "my-plugin" */
  name: string;
  /** Semver version string, e.g. "1.0.0" */
  version: string;
  /** Human-readable description */
  description: string;
  /** Entry file relative to plugin root (e.g. "index.js") */
  main?: string;
  /** Capabilities the plugin requires — checked by sandbox */
  permissions?: PluginPermission[];
  /** Optional author info */
  author?: string | { name: string; url?: string };
  /** Optional keywords for discovery */
  keywords?: string[];
  /** Optional homepage URL */
  homepage?: string;
}

// ============================================================================
// Hook Definition
// ============================================================================

/**
 * A hook contributed by a plugin.
 * Same shape as Hook (hooks/types.ts) but `enabled` defaults to true if omitted.
 * PluginLoader sets enabled=true when registering with HookRegistry.
 */
export type HookDefinition = Omit<Hook, 'enabled'> & {
  enabled?: boolean;
};

// ============================================================================
// BuddyPlugin — the contract every plugin implements
// ============================================================================

/**
 * Main interface that every Buddy plugin must export as its default export.
 *
 * Minimal plugin:
 *   export default { name: 'x', version: '1.0.0', description: '...' }
 *
 * Plugin with tools:
 *   export default definePlugin({ name: 'x', version: '1.0.0', description: '...',
 *     tools: [ defineTool({ name: 'x/hello', ... }) ],
 *     async onLoad(ctx) { ctx.logger.info('loaded') }
 *   })
 */
export interface BuddyPlugin {
  /** Unique identifier — must match manifest.name if manifest is present */
  name: string;
  /** Semver version string */
  version: string;
  /** Human-readable description */
  description: string;
  /** Optional author information */
  author?: string;

  // ── Contributions ──────────────────────────────────────────────────────

  /** New MCP tools to register in the ToolRegistry */
  tools?: MCPTool[];
  /** New agent type definitions (metadata only — not full child processes) */
  agents?: AgentDefinition[];
  /** New hooks to register in the HookRegistry */
  hooks?: HookDefinition[];

  // ── Lifecycle ──────────────────────────────────────────────────────────

  /**
   * Called after all tools and hooks have been registered.
   * The context is sandboxed to the plugin's declared permissions.
   */
  onLoad?(context: PluginContext): Promise<void>;

  /**
   * Called before tools and hooks are unregistered.
   * Errors are swallowed — unload always succeeds.
   */
  onUnload?(): Promise<void>;
}

// ============================================================================
// IMCPServer — minimal interface exposed to plugins
// ============================================================================

/**
 * Subset of MCPServer exposed via PluginContext.
 * Plugins should never need direct access to the full server.
 */
export interface IMCPServer {
  /** Register a single tool. Returns false if name already taken. */
  registerTool(tool: MCPTool): boolean;
  /** Batch register tools. */
  registerTools(tools: MCPTool[]): { registered: number; failed: string[] };
  /** Remove a tool by name. Returns false if not found. */
  unregisterTool(name: string): boolean;
}

// ============================================================================
// PluginContext — injected into onLoad()
// ============================================================================

/**
 * The context object passed to BuddyPlugin.onLoad().
 * Created by PluginSecurity.createSandbox() — each field is a Proxy that
 * checks the plugin's declared permissions before allowing access.
 *
 * Maps to Ruflo's PluginContext shape:
 *   Ruflo: mcpServer, agentManager, memoryBackend, hookRegistry, logger
 *   Buddy: same — identical conceptual contract
 */
export interface PluginContext {
  /** Sandboxed MCP server — register/unregister tools */
  mcpServer: IMCPServer;
  /** Agent lifecycle manager — spawn/terminate agents */
  agentManager: AgentManager;
  /** Hybrid SQLite+LanceDB memory backend */
  memoryBackend: HybridBackend;
  /** Hook registry — register new event hooks */
  hookRegistry: HookRegistry;
  /** Logger scoped to the plugin */
  logger: ILogger;
}

// ============================================================================
// LoadedPlugin — runtime registry entry
// ============================================================================

export type PluginStatus = 'loading' | 'loaded' | 'error' | 'unloaded';

/**
 * Entry stored in PluginRegistry for every loaded plugin.
 * Tracks contributions so they can be fully reversed on unload.
 */
export interface LoadedPlugin {
  /** The plugin object as exported */
  plugin: BuddyPlugin;
  /** Parsed plugin.json if present */
  manifest?: PluginManifest;
  /** Current lifecycle status */
  status: PluginStatus;
  /** When the plugin was activated */
  loadedAt: Date;
  /** Error message when status === 'error' */
  error?: string;
  /** Original file path — stored so reload() can re-import */
  sourcePath?: string;
  /** Tool names registered by this plugin — unregistered on unload */
  registeredToolNames: string[];
  /** Hook IDs registered by this plugin — unregistered on unload */
  registeredHookIds: string[];
}

// ============================================================================
// ValidationResult
// ============================================================================

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}
