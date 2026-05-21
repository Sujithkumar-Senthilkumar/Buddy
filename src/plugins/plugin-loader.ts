/**
 * Buddy Plugins — Plugin Loader (Phase 12)
 *
 * Handles the full lifecycle of loading and unloading plugins:
 *
 *   loadFromPath(path)     — resolve absolute path, read optional plugin.json,
 *                            validate manifest, dynamic import(), activate
 *   loadFromPackage(name)  — resolve npm package entry via createRequire, then
 *                            delegate to loadFromPath
 *   unload(name)           — call onUnload(), remove tools + hooks, clear registry
 *   reload(name)           — unload + loadFromPath using stored sourcePath
 *
 * Activation sequence (_activate):
 *   1. PluginRegistry.register() → status = 'loading'
 *   2. PluginSecurity.createSandbox() → scoped PluginContext
 *   3. Register tools into MCPServer
 *   4. Register hooks into HookRegistry
 *   5. Call plugin.onLoad(sandboxCtx)
 *   6. PluginRegistry.markLoaded() → status = 'loaded'
 *
 * Safety rules (mirrors Ruflo hook-handler.cjs lessons):
 *   - onUnload() errors are swallowed — unload ALWAYS succeeds
 *   - A plugin that fails onLoad() is marked 'error' and rethrows to caller
 *   - Tool/hook contributions are tracked so unload is fully reversible
 */

import { resolve, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

import type { PluginRegistry } from './plugin-registry.js';
import type { PluginSecurity } from './plugin-security.js';
import type {
  BuddyPlugin,
  PluginContext,
  PluginManifest,
} from './types.js';

// ============================================================================
// PluginLoader
// ============================================================================

export class PluginLoader {
  constructor(
    private readonly registry: PluginRegistry,
    private readonly security: PluginSecurity,
    private readonly context: PluginContext,
  ) {}

  // --------------------------------------------------------------------------
  // loadFromPath
  // --------------------------------------------------------------------------

  /**
   * Load a plugin from an absolute or relative file path.
   *
   * The path should point to the plugin's entry file (e.g. index.js / index.ts).
   * A sibling `plugin.json` is loaded as the manifest if it exists.
   */
  async loadFromPath(pluginPath: string): Promise<void> {
    const absolutePath = resolve(pluginPath);
    const pluginDir = dirname(absolutePath);

    // ── Optional manifest ────────────────────────────────────────────────
    const manifest = await this._tryLoadManifest(pluginDir);

    if (manifest) {
      const validation = this.security.validateManifest(manifest);
      if (!validation.valid) {
        throw new Error(
          `Plugin manifest at '${pluginDir}/plugin.json' is invalid: ${validation.errors.join('; ')}`,
        );
      }
    }

    // ── Dynamic import ───────────────────────────────────────────────────
    const fileUrl = pathToFileURL(absolutePath).href;
    let mod: { default?: unknown };
    try {
      mod = await import(fileUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to import plugin from '${absolutePath}': ${msg}`);
    }

    const plugin = (mod.default ?? mod) as BuddyPlugin;
    this._assertValidPlugin(plugin, absolutePath);

    // Manifest name must match plugin object name if both are present
    if (manifest && manifest.name && plugin.name !== manifest.name) {
      throw new Error(
        `Plugin name mismatch: plugin.json says '${manifest.name}' but plugin exports name '${plugin.name}'`,
      );
    }

    await this._activate(plugin, manifest, absolutePath);
  }

  // --------------------------------------------------------------------------
  // loadFromPackage
  // --------------------------------------------------------------------------

  /**
   * Load a plugin that is installed as an npm package.
   * Resolves the package's main entry file and delegates to loadFromPath.
   */
  async loadFromPackage(packageName: string): Promise<void> {
    const req = createRequire(import.meta.url);
    let entryPath: string;
    try {
      entryPath = req.resolve(packageName);
    } catch {
      throw new Error(`Cannot resolve npm package '${packageName}'. Is it installed?`);
    }
    await this.loadFromPath(entryPath);
  }

  // --------------------------------------------------------------------------
  // unload
  // --------------------------------------------------------------------------

  /**
   * Unload a plugin by name.
   *
   * Sequence:
   *   1. Call plugin.onUnload() — errors swallowed
   *   2. Remove all registered tools from MCPServer
   *   3. Unregister all hooks from HookRegistry
   *   4. Remove from PluginRegistry
   */
  async unload(name: string): Promise<void> {
    const entry = this.registry.get(name);
    if (!entry) throw new Error(`Plugin '${name}' is not loaded`);

    // 1. Lifecycle cleanup — never throws
    try {
      await entry.plugin.onUnload?.();
    } catch {
      // swallow — unload must always succeed
    }

    // 2. Remove tools
    for (const toolName of entry.registeredToolNames) {
      this.context.mcpServer.unregisterTool(toolName);
    }

    // 3. Remove hooks
    for (const hookId of entry.registeredHookIds) {
      this.context.hookRegistry.unregister(hookId);
    }

    // 4. Remove from registry
    this.registry.unregister(name);
  }

  // --------------------------------------------------------------------------
  // reload
  // --------------------------------------------------------------------------

  /**
   * Reload a plugin: unload it then re-import from the original source path.
   * Requires that the plugin was loaded via loadFromPath (sourcePath is stored).
   */
  async reload(name: string): Promise<void> {
    const entry = this.registry.get(name);
    if (!entry) throw new Error(`Plugin '${name}' is not loaded`);
    if (!entry.sourcePath) {
      throw new Error(
        `Plugin '${name}' has no stored sourcePath. ` +
        `Use unload() + loadFromPath() explicitly.`,
      );
    }
    const sourcePath = entry.sourcePath;
    await this.unload(name);
    await this.loadFromPath(sourcePath);
  }

  // --------------------------------------------------------------------------
  // _activate (private)
  // --------------------------------------------------------------------------

  private async _activate(
    plugin: BuddyPlugin,
    manifest: PluginManifest | undefined,
    sourcePath: string,
  ): Promise<void> {
    // Create registry entry (status = 'loading')
    this.registry.register(plugin, manifest, sourcePath);

    try {
      // Build permission-scoped context
      const sandboxCtx = this.security.createSandbox(plugin, this.context, manifest);

      // ── Register tools ─────────────────────────────────────────────────
      const registeredToolNames: string[] = [];
      for (const tool of plugin.tools ?? []) {
        const ok = this.context.mcpServer.registerTool(tool);
        if (ok) registeredToolNames.push(tool.name);
      }

      // ── Register hooks ─────────────────────────────────────────────────
      const registeredHookIds: string[] = [];
      for (const hookDef of plugin.hooks ?? []) {
        const hook = { ...hookDef, enabled: hookDef.enabled ?? true };
        this.context.hookRegistry.register(hook);
        registeredHookIds.push(hook.id);
      }

      // ── Lifecycle: onLoad ──────────────────────────────────────────────
      await plugin.onLoad?.(sandboxCtx);

      // Commit → status = 'loaded'
      this.registry.markLoaded(plugin.name, registeredToolNames, registeredHookIds);

    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.registry.markError(plugin.name, msg);
      throw err;
    }
  }

  // --------------------------------------------------------------------------
  // Private helpers
  // --------------------------------------------------------------------------

  /**
   * Try to load and parse plugin.json from the plugin directory.
   * Returns undefined if the file does not exist.
   */
  private async _tryLoadManifest(pluginDir: string): Promise<PluginManifest | undefined> {
    const manifestPath = join(pluginDir, 'plugin.json');
    if (!existsSync(manifestPath)) return undefined;

    try {
      const raw = await readFile(manifestPath, 'utf-8');
      return JSON.parse(raw) as PluginManifest;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to parse plugin.json at '${manifestPath}': ${msg}`);
    }
  }

  private _assertValidPlugin(plugin: unknown, path: string): asserts plugin is BuddyPlugin {
    if (
      typeof plugin !== 'object' ||
      plugin === null ||
      typeof (plugin as BuddyPlugin).name !== 'string' ||
      typeof (plugin as BuddyPlugin).version !== 'string'
    ) {
      throw new Error(
        `Plugin at '${path}' must export a default object with at least { name, version }`,
      );
    }
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createPluginLoader(
  registry: PluginRegistry,
  security: PluginSecurity,
  context: PluginContext,
): PluginLoader {
  return new PluginLoader(registry, security, context);
}
