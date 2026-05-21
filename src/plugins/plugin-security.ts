/**
 * Buddy Plugins — Plugin Security (Phase 12)
 *
 * Three responsibilities:
 *
 *   1. validateManifest(manifest)
 *      — Checks that plugin.json has correct shape and valid permissions.
 *        Returns a ValidationResult (never throws).
 *
 *   2. hasPermission(manifest, permission)
 *      — Returns true if the permission is declared in manifest.permissions.
 *        When manifest is undefined (plugin loaded directly from path without
 *        a plugin.json) all permissions are implicitly granted — trusting the
 *        developer who chose to load that path.
 *
 *   3. createSandbox(plugin, context, manifest)
 *      — Returns a PluginContext where each service method is wrapped in a
 *        Proxy that calls hasPermission() before delegating. This ensures
 *        that even if a plugin calls context.memoryBackend.store() directly,
 *        it will get an error if it never declared 'memory:write'.
 *
 * Mirrors Ruflo's AIDefence 3-gate pattern (ADR-0001):
 *   Ruflo: PII-gate → sanitization-gate → injection-gate (on data)
 *   Buddy: tools-gate → hooks-gate → memory-gate → agents-gate (on capabilities)
 *
 * NOTE: fs:read / fs:write / network:outbound are declared permissions that
 * Buddy cannot technically enforce at the Node.js level without a VM sandbox.
 * They are honesty declarations — the plugin author states what it does.
 * Future phases may add a vm.runInContext() sandbox for stricter enforcement.
 */

import type {
  BuddyPlugin,
  PluginManifest,
  PluginPermission,
  PluginContext,
  ValidationResult,
} from './types.js';
import type { MCPTool } from '../mcp/types.js';
import type { Hook } from '../hooks/types.js';

// ============================================================================
// Constants
// ============================================================================

const VALID_PERMISSIONS = new Set<PluginPermission>([
  'memory:read', 'memory:write',
  'agents:spawn', 'agents:terminate',
  'tools:register', 'hooks:register',
  'fs:read', 'fs:write',
  'network:outbound',
]);

/** Minimum semver: at least major.minor.patch */
const SEMVER_RE = /^\d+\.\d+\.\d+/;

/** Plugin name: lowercase letters, digits, hyphens, underscores only */
const PLUGIN_NAME_RE = /^[a-z0-9][a-z0-9-_]*$/;

// ============================================================================
// PluginSecurity
// ============================================================================

export class PluginSecurity {
  // --------------------------------------------------------------------------
  // validateManifest
  // --------------------------------------------------------------------------

  /**
   * Validate a parsed plugin.json object.
   * Returns { valid: true, errors: [] } on success, or { valid: false, errors: [...] }.
   * Never throws.
   */
  validateManifest(manifest: unknown): ValidationResult {
    const errors: string[] = [];

    if (typeof manifest !== 'object' || manifest === null) {
      return { valid: false, errors: ['manifest must be a JSON object'] };
    }

    const m = manifest as Record<string, unknown>;

    // name
    if (!m['name'] || typeof m['name'] !== 'string') {
      errors.push('name is required and must be a string');
    } else if (!PLUGIN_NAME_RE.test(m['name'] as string)) {
      errors.push(
        `name '${m['name']}' is invalid — must start with a letter/digit, ` +
        'contain only lowercase letters, digits, hyphens, and underscores',
      );
    }

    // version
    if (!m['version'] || typeof m['version'] !== 'string') {
      errors.push('version is required and must be a string');
    } else if (!SEMVER_RE.test(m['version'] as string)) {
      errors.push(`version '${m['version']}' is not valid semver (e.g. 1.0.0)`);
    }

    // description
    if (!m['description'] || typeof m['description'] !== 'string') {
      errors.push('description is required and must be a non-empty string');
    } else if ((m['description'] as string).trim().length === 0) {
      errors.push('description must not be empty');
    }

    // permissions (optional — but each entry must be a known value)
    if (m['permissions'] !== undefined) {
      if (!Array.isArray(m['permissions'])) {
        errors.push('permissions must be an array');
      } else {
        for (const perm of m['permissions'] as unknown[]) {
          if (typeof perm !== 'string') {
            errors.push(`permission entry must be a string, got ${typeof perm}`);
          } else if (!VALID_PERMISSIONS.has(perm as PluginPermission)) {
            errors.push(`unknown permission '${perm}'`);
          }
        }
      }
    }

    return { valid: errors.length === 0, errors };
  }

  // --------------------------------------------------------------------------
  // hasPermission
  // --------------------------------------------------------------------------

  /**
   * Returns true if the given permission is declared in manifest.permissions.
   *
   * When manifest is undefined (no plugin.json / trusted load from path):
   *   → all permissions are implicitly granted.
   *
   * When manifest is present but permissions array is missing/empty:
   *   → no permissions are granted (minimal trust).
   */
  hasPermission(manifest: PluginManifest | undefined, permission: PluginPermission): boolean {
    if (!manifest) return true; // trusted path load — no manifest = full access
    if (!manifest.permissions) return false;
    return manifest.permissions.includes(permission);
  }

  // --------------------------------------------------------------------------
  // createSandbox
  // --------------------------------------------------------------------------

  /**
   * Returns a PluginContext where each service is wrapped in a Proxy that
   * enforces the plugin's declared permissions before delegating to the
   * real implementation.
   *
   * Throwing from a Proxy trap surfaces as a readable error:
   *   "Plugin 'my-plugin' requires permission 'memory:write'"
   */
  createSandbox(
    plugin: BuddyPlugin,
    context: PluginContext,
    manifest?: PluginManifest,
  ): PluginContext {
    const check = (permission: PluginPermission): void => {
      if (!this.hasPermission(manifest, permission)) {
        throw new Error(
          `Plugin '${plugin.name}' tried to use '${permission}' ` +
          `but did not declare it in plugin.json permissions`,
        );
      }
    };

    // ── Sandboxed MCPServer ────────────────────────────────────────────────
    const sandboxedMcpServer: PluginContext['mcpServer'] = {
      registerTool: (tool: MCPTool) => {
        check('tools:register');
        return context.mcpServer.registerTool(tool);
      },
      registerTools: (tools: MCPTool[]) => {
        check('tools:register');
        return context.mcpServer.registerTools(tools);
      },
      unregisterTool: (name: string) => {
        check('tools:register');
        return context.mcpServer.unregisterTool(name);
      },
    };

    // ── Sandboxed HookRegistry ────────────────────────────────────────────
    const sandboxedHookRegistry = new Proxy(context.hookRegistry, {
      get(target, prop: string | symbol) {
        if (prop === 'register') {
          return (hook: Hook) => {
            check('hooks:register');
            return target.register(hook);
          };
        }
        // All other methods (unregister, enable, disable, fire, list) pass through.
        // Plugins only need 'hooks:register' to register; reading metrics is free.
        const value = (target as unknown as Record<string | symbol, unknown>)[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    // ── Sandboxed AgentManager ────────────────────────────────────────────
    const sandboxedAgentManager = new Proxy(context.agentManager, {
      get(target, prop: string | symbol) {
        if (prop === 'spawn') {
          return (...args: Parameters<typeof target.spawn>) => {
            check('agents:spawn');
            return target.spawn(...args);
          };
        }
        if (prop === 'terminate' || prop === 'terminateAll') {
          return (...args: unknown[]) => {
            check('agents:terminate');
            const record = target as unknown as Record<string | symbol, unknown>;
            return record[prop] instanceof Function
              ? (record[prop] as (...a: unknown[]) => unknown)(...args)
              : undefined;
          };
        }
        const value = (target as unknown as Record<string | symbol, unknown>)[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    // ── Sandboxed HybridBackend ────────────────────────────────────────────
    const sandboxedMemoryBackend = new Proxy(context.memoryBackend, {
      get(target, prop: string | symbol) {
        const writeMethods = new Set(['store', 'delete']);
        const readMethods  = new Set(['retrieve', 'query', 'hybridSearch', 'textSearch']);
        const record = target as unknown as Record<string | symbol, unknown>;

        if (typeof prop === 'string' && writeMethods.has(prop)) {
          return (...args: unknown[]) => {
            check('memory:write');
            return record[prop] instanceof Function
              ? (record[prop] as (...a: unknown[]) => unknown)(...args)
              : undefined;
          };
        }
        if (typeof prop === 'string' && readMethods.has(prop)) {
          return (...args: unknown[]) => {
            check('memory:read');
            return record[prop] instanceof Function
              ? (record[prop] as (...a: unknown[]) => unknown)(...args)
              : undefined;
          };
        }
        const value = record[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    return {
      mcpServer:     sandboxedMcpServer,
      hookRegistry:  sandboxedHookRegistry as PluginContext['hookRegistry'],
      agentManager:  sandboxedAgentManager as PluginContext['agentManager'],
      memoryBackend: sandboxedMemoryBackend as PluginContext['memoryBackend'],
      logger:        context.logger,
    };
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createPluginSecurity(): PluginSecurity {
  return new PluginSecurity();
}
