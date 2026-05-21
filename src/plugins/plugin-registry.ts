/**
 * Buddy Plugins — Plugin Registry (Phase 12)
 *
 * In-memory store of all loaded plugins. Each entry is a LoadedPlugin that
 * tracks the plugin object, its manifest, lifecycle status, and every tool/hook
 * it contributed — so they can be fully reversed on unload.
 *
 * PluginLoader is the only writer; consumers call list() / get() / has().
 *
 * Mirrors Ruflo's plugin-registry concept:
 *   Ruflo: Claude Code manages a per-session plugin map internally
 *   Buddy: we own the registry because there is no host runtime
 */

import { EventEmitter } from 'node:events';
import type {
  BuddyPlugin,
  LoadedPlugin,
  PluginManifest,
  PluginStatus,
} from './types.js';

// ============================================================================
// PluginRegistry
// ============================================================================

export class PluginRegistry extends EventEmitter {
  private readonly plugins = new Map<string, LoadedPlugin>();

  // --------------------------------------------------------------------------
  // Registration (called by PluginLoader._activate)
  // --------------------------------------------------------------------------

  /**
   * Create a new registry entry with status='loading'.
   * Throws if a plugin with the same name is already registered.
   */
  register(plugin: BuddyPlugin, manifest?: PluginManifest, sourcePath?: string): LoadedPlugin {
    if (this.plugins.has(plugin.name)) {
      throw new Error(`Plugin '${plugin.name}' is already registered. Unload it first.`);
    }

    const entry: LoadedPlugin = {
      plugin,
      manifest,
      status: 'loading',
      loadedAt: new Date(),
      sourcePath,
      registeredToolNames: [],
      registeredHookIds: [],
    };

    this.plugins.set(plugin.name, entry);
    this.emit('plugin:registered', { name: plugin.name });
    return entry;
  }

  /**
   * Transition a plugin to 'loaded' and record its contributions.
   * Called by PluginLoader after tools and hooks have been registered
   * and onLoad() has completed successfully.
   */
  markLoaded(
    name: string,
    registeredToolNames: string[],
    registeredHookIds: string[],
  ): void {
    const entry = this.requireEntry(name);
    entry.status = 'loaded';
    entry.registeredToolNames = registeredToolNames;
    entry.registeredHookIds = registeredHookIds;
    delete entry.error;
    this.emit('plugin:loaded', { name });
  }

  /**
   * Transition a plugin to 'error' and store the error message.
   * Called by PluginLoader when onLoad() throws or tool registration fails.
   */
  markError(name: string, error: string): void {
    const entry = this.requireEntry(name);
    entry.status = 'error';
    entry.error = error;
    this.emit('plugin:error', { name, error });
  }

  // --------------------------------------------------------------------------
  // Removal (called by PluginLoader.unload)
  // --------------------------------------------------------------------------

  /**
   * Remove a plugin entry entirely from the registry.
   * Returns false if no entry was found.
   */
  unregister(name: string): boolean {
    const existed = this.plugins.delete(name);
    if (existed) this.emit('plugin:unregistered', { name });
    return existed;
  }

  // --------------------------------------------------------------------------
  // Queries
  // --------------------------------------------------------------------------

  get(name: string): LoadedPlugin | undefined {
    return this.plugins.get(name);
  }

  list(): LoadedPlugin[] {
    return Array.from(this.plugins.values());
  }

  /** List only plugins with status === 'loaded' */
  listLoaded(): LoadedPlugin[] {
    return this.list().filter(e => e.status === 'loaded');
  }

  has(name: string): boolean {
    return this.plugins.has(name);
  }

  get size(): number {
    return this.plugins.size;
  }

  // --------------------------------------------------------------------------
  // Internal helpers
  // --------------------------------------------------------------------------

  private requireEntry(name: string): LoadedPlugin {
    const entry = this.plugins.get(name);
    if (!entry) throw new Error(`Plugin '${name}' not found in registry`);
    return entry;
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createPluginRegistry(): PluginRegistry {
  return new PluginRegistry();
}

// Singleton for use by PluginLoader and MCP plugin-tools
let _instance: PluginRegistry | null = null;

export function getPluginRegistry(): PluginRegistry {
  if (!_instance) _instance = createPluginRegistry();
  return _instance;
}

export function resetPluginRegistry(): void {
  _instance = null;
}
