# Phase 12 — Plugin System

## Goal
Build a plugin system that lets you extend Buddy with custom tools, agents, and hooks without modifying core code.

## What You're Building

```
src/plugins/
├── plugin-registry.ts
├── plugin-loader.ts
├── plugin-sdk.ts
├── plugin-security.ts
└── types.ts
```

## Step 1 — Types (types.ts)

```typescript
interface BuddyPlugin {
  name: string
  version: string
  description: string
  author?: string

  // What the plugin provides
  tools?: MCPTool[]           // new MCP tools
  agents?: AgentDefinition[]  // new agent types
  hooks?: HookDefinition[]    // new hooks

  // Lifecycle
  onLoad?(context: PluginContext): Promise<void>
  onUnload?(): Promise<void>
}

interface PluginContext {
  mcpServer: IMCPServer
  agentManager: AgentManager
  memoryBackend: HybridBackend
  hookRegistry: HookRegistry
  logger: ILogger
}

interface PluginManifest {
  name: string
  version: string
  description: string
  main: string          // entry file
  permissions: PluginPermission[]
}

type PluginPermission =
  | 'memory:read'
  | 'memory:write'
  | 'agents:spawn'
  | 'agents:terminate'
  | 'tools:register'
  | 'hooks:register'
  | 'fs:read'
  | 'fs:write'
  | 'network:outbound'
```

## Step 2 — Plugin Registry (plugin-registry.ts)

```typescript
class PluginRegistry {
  private plugins: Map<string, LoadedPlugin>

  // Register a plugin
  register(plugin: BuddyPlugin): void

  // Unregister a plugin
  unregister(name: string): void

  // Get plugin by name
  get(name: string): LoadedPlugin | undefined

  // List all plugins
  list(): LoadedPlugin[]

  // Check if plugin is loaded
  has(name: string): boolean
}
```

## Step 3 — Plugin Loader (plugin-loader.ts)

```typescript
class PluginLoader {
  constructor(
    private registry: PluginRegistry,
    private security: PluginSecurity,
    private context: PluginContext
  )

  // Load plugin from file path
  async loadFromPath(pluginPath: string): Promise<void>

  // Load plugin from npm package
  async loadFromPackage(packageName: string): Promise<void>

  // Unload a plugin
  async unload(name: string): Promise<void>

  // Reload a plugin (unload + load)
  async reload(name: string): Promise<void>
}
```

## Step 4 — Plugin Security (plugin-security.ts)

```typescript
class PluginSecurity {
  // Validate plugin manifest
  validateManifest(manifest: PluginManifest): ValidationResult

  // Check if plugin has required permission
  hasPermission(plugin: BuddyPlugin, permission: PluginPermission): boolean

  // Sandbox plugin execution
  createSandbox(plugin: BuddyPlugin, context: PluginContext): PluginContext
}
```

## Step 5 — Plugin SDK (plugin-sdk.ts)

Helper utilities for plugin authors:

```typescript
// Plugin authors import from this
export function definePlugin(plugin: BuddyPlugin): BuddyPlugin {
  return plugin
}

export function defineTool(tool: MCPTool): MCPTool {
  return tool
}

export function defineAgent(agent: AgentDefinition): AgentDefinition {
  return agent
}

export function defineHook(hook: HookDefinition): HookDefinition {
  return hook
}
```

## Example Plugin

```typescript
// my-plugin/index.ts
import { definePlugin, defineTool } from '@buddy/plugin-sdk'

export default definePlugin({
  name: 'my-plugin',
  version: '1.0.0',
  description: 'My custom Buddy plugin',

  tools: [
    defineTool({
      name: 'my-plugin/hello',
      description: 'Say hello',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' }
        }
      },
      handler: async (input) => {
        return { message: `Hello, ${input.name}!` }
      },
      category: 'my-plugin',
    })
  ],

  async onLoad(context) {
    context.logger.info('My plugin loaded!')
  },

  async onUnload() {
    // cleanup
  }
})
```

## Acceptance Criteria

- [ ] Plugins load from file path
- [ ] Plugin tools registered in MCP server
- [ ] Plugin hooks registered in hook registry
- [ ] Plugin unload removes all contributions
- [ ] Permission system prevents unauthorized access
- [ ] All tests pass

## Next Phase

Once Phase 12 is complete → [Phase 13: Federation](phase-13-federation.md)
