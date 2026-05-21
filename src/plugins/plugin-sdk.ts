/**
 * Buddy Plugins — Plugin SDK (Phase 12)
 *
 * Pass-through factory helpers for plugin authors.
 * Importing from this module gives TypeScript inference without needing
 * to import types directly from internal Buddy paths.
 *
 * Usage in a plugin:
 *   import { definePlugin, defineTool, defineHook } from '@buddy/plugin-sdk'
 *   // or during development:
 *   import { definePlugin, defineTool, defineHook } from '../src/plugins/plugin-sdk.js'
 *
 *   export default definePlugin({
 *     name: 'my-plugin',
 *     version: '1.0.0',
 *     description: 'Does something useful',
 *
 *     tools: [
 *       defineTool({
 *         name: 'my-plugin/greet',
 *         description: 'Return a greeting',
 *         inputSchema: {
 *           type: 'object',
 *           properties: { name: { type: 'string', description: 'Name to greet' } },
 *           required: ['name'],
 *         },
 *         handler: async (input) => {
 *           const { name } = input as { name: string }
 *           return { message: `Hello, ${name}!` }
 *         },
 *         category: 'my-plugin',
 *         tags: ['my-plugin', 'greeting'],
 *       }),
 *     ],
 *
 *     async onLoad(ctx) {
 *       ctx.logger.info('my-plugin loaded')
 *     },
 *   })
 *
 * Why identity functions?
 *   They give TypeScript full inference on the argument without any
 *   runtime overhead (compile-time only). Same pattern as Zod's z.object(),
 *   Vite's defineConfig(), and Ruflo's definePlugin() helper.
 */

import type { BuddyPlugin, HookDefinition } from './types.js';
import type { MCPTool } from '../mcp/types.js';
import type { AgentDefinition } from '../agents/types.js';

// ============================================================================
// definePlugin
// ============================================================================

/**
 * Define a Buddy plugin with full type inference.
 *
 * @example
 * export default definePlugin({
 *   name: 'my-plugin',
 *   version: '1.0.0',
 *   description: 'My plugin',
 * })
 */
export function definePlugin(plugin: BuddyPlugin): BuddyPlugin {
  return plugin;
}

// ============================================================================
// defineTool
// ============================================================================

/**
 * Define an MCP tool for use inside a plugin's `tools` array.
 *
 * @example
 * defineTool({
 *   name: 'my-plugin/hello',
 *   description: 'Say hello',
 *   inputSchema: { type: 'object', properties: { name: { type: 'string' } } },
 *   handler: async (input) => ({ message: `Hello, ${(input as any).name}!` }),
 *   category: 'my-plugin',
 * })
 */
export function defineTool(tool: MCPTool): MCPTool {
  return tool;
}

// ============================================================================
// defineAgent
// ============================================================================

/**
 * Define an agent type contributed by a plugin.
 * The definition is metadata only (system prompt + capabilities + role).
 * Buddy's AgentManager uses it to spawn child processes of the given type.
 *
 * @example
 * defineAgent({
 *   type: 'coder',        // must be a valid AgentType
 *   role: 'worker',
 *   systemPrompt: '...',
 *   capabilities: ['write TypeScript', 'fix bugs'],
 * })
 */
export function defineAgent(agent: AgentDefinition): AgentDefinition {
  return agent;
}

// ============================================================================
// defineHook
// ============================================================================

/**
 * Define a hook contributed by a plugin.
 *
 * @example
 * defineHook({
 *   id: 'my-plugin:post-edit',
 *   event: 'post-edit',
 *   name: 'My Plugin Post-Edit',
 *   description: 'Run after every file edit',
 *   handler: async (ctx) => {
 *     return { success: true, data: { file: ctx.file } }
 *   },
 *   priority: 100,
 *   tags: ['my-plugin'],
 * })
 */
export function defineHook(hook: HookDefinition): HookDefinition {
  return hook;
}
