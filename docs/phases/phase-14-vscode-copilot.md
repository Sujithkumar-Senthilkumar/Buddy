# Phase 14 — VS Code Extension + Copilot Integration

## Goal
Build the VS Code extension that wires everything together — @buddy Copilot Chat Participant
(with SPARC auto-orchestration), sidebar panel, and VS Code event hooks.

## How Plain Text Works (SPARC by Default)

When the user types any plain text into `@buddy`, it automatically runs the full SPARC pipeline:

```
@buddy build a C# JWT auth REST API
        ↓
SparcOrchestrator.run(task, namespace)
        ↓
Phase 1 — Specification  (researcher)    → artifact stored in HybridBackend
Phase 2 — Pseudocode     (architect)     → reads Phase 1, stores Phase 2
Phase 3 — Architecture   (architect)     → reads Phases 1+2, stores Phase 3
Phase 4 — Refinement     (coder+tester+security parallel) → reads all prior
Phase 5 — Completion     (reviewer)      → final report, all artifacts
```

No need to specify agents, namespaces, or topology. Just describe the task.

## Slash Commands

| Command | Description |
|---|---|
| `/sparc <task>` | Explicit SPARC run (same as plain text) |
| `/status` | Show running agents and swarms |
| `/memory <query>` | Search HybridBackend memory |
| `/spawn <type> <task>` | Spawn a single named agent |
| `/swarm [topology] <task>` | Init a swarm and route task |
| `/health` | MCP server health check |


## What You're Building

```
src/extension/
├── extension.ts
├── chat-participant.ts
├── mcp-client.ts
├── event-hooks.ts
├── sidebar/
│   ├── panel.ts
│   └── ui/
│       ├── App.tsx
│       ├── AgentList.tsx
│       ├── SwarmView.tsx
│       ├── MemoryView.tsx
│       └── index.tsx
└── types.ts

package.json          ← VS Code extension manifest
```

## Dependencies

```bash
# In src/extension/
pnpm add @types/vscode
pnpm add -D @vscode/vsce

# For sidebar UI
pnpm add react react-dom
pnpm add -D @types/react @types/react-dom vite
```

## Step 1 — Extension Manifest (package.json)

```json
{
  "name": "buddy",
  "displayName": "Buddy — Multi-Agent AI",
  "description": "Multi-agent AI orchestration for GitHub Copilot",
  "version": "0.1.0",
  "engines": { "vscode": "^1.85.0" },
  "categories": ["AI", "Other"],
  "activationEvents": ["onStartupFinished"],
  "main": "./dist/extension.js",
  "contributes": {
    "chatParticipants": [
      {
        "id": "buddy.agent",
        "name": "buddy",
        "description": "Multi-agent AI orchestration",
        "isSticky": true
      }
    ],
    "viewsContainers": {
      "activitybar": [
        {
          "id": "buddy-sidebar",
          "title": "Buddy",
          "icon": "assets/buddy-icon.svg"
        }
      ]
    },
    "views": {
      "buddy-sidebar": [
        { "type": "webview", "id": "buddy.dashboard", "name": "Dashboard" }
      ]
    },
    "commands": [
      { "command": "buddy.startMCP", "title": "Buddy: Start MCP Server" },
      { "command": "buddy.stopMCP", "title": "Buddy: Stop MCP Server" },
      { "command": "buddy.showDashboard", "title": "Buddy: Show Dashboard" }
    ]
  }
}
```

## Step 2 — MCP Client (mcp-client.ts)

Connects the extension to the Buddy MCP server:

```typescript
class MCPClient {
  private process: ChildProcess | null = null
  private requestId = 0
  private pending: Map<number, { resolve: Function; reject: Function }>

  // Start MCP server as child process
  async start(): Promise<void> {
    this.process = spawn('npx', ['tsx', 'd:/AI/Buddy/src/mcp/server-entry.ts'], {
      stdio: ['pipe', 'pipe', 'pipe']
    })

    // Parse JSON-RPC responses from stdout
    this.process.stdout.on('data', (data) => {
      const lines = data.toString().split('\n').filter(Boolean)
      for (const line of lines) {
        try {
          const response = JSON.parse(line)
          this.handleResponse(response)
        } catch { /* skip non-JSON */ }
      }
    })

    // Initialize
    await this.call('initialize', { clientInfo: { name: 'buddy-vscode' } })
  }

  // Call an MCP tool
  async call(method: string, params?: unknown): Promise<unknown> {
    const id = ++this.requestId
    const request = { jsonrpc: '2.0', id, method, params }

    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.process?.stdin?.write(JSON.stringify(request) + '\n')
    })
  }

  // Shorthand for tools/call
  async tool(name: string, args?: unknown): Promise<unknown> {
    return this.call('tools/call', { name, arguments: args })
  }

  async stop(): Promise<void> {
    this.process?.kill()
    this.process = null
  }
}
```

## Step 3 — Chat Participant (chat-participant.ts)

The @buddy Copilot Chat Participant:

```typescript
export function registerChatParticipant(
  context: vscode.ExtensionContext,
  mcpClient: MCPClient
): void {
  const participant = vscode.chat.createChatParticipant(
    'buddy.agent',
    async (request, chatContext, stream, token) => {
      const userMessage = request.prompt

      // Show thinking indicator
      stream.progress('Buddy is thinking...')

      try {
        // 1. Route the task
        const route = await mcpClient.tool('tasks/create', {
          description: userMessage,
        })

        // 2. If needs swarm, init it
        if (route.useSwarm) {
          stream.progress(`Starting swarm with ${route.agents.join(', ')} agents...`)
          await mcpClient.tool('swarm/init', {
            topology: route.topology || 'hierarchical',
            maxAgents: route.agents.length,
          })
        }

        // 3. Spawn agents
        for (const agentType of route.agents) {
          stream.progress(`Spawning ${agentType} agent...`)
          await mcpClient.tool('agent/spawn', {
            agentType,
            task: userMessage,
            namespace: route.taskId,
          })
        }

        // 4. Stream result back
        stream.markdown(`**Buddy** is working on: *${userMessage}*\n\n`)
        stream.markdown(`Agents: ${route.agents.join(', ')}\n\n`)

        // 5. Get result from memory when done
        const result = await mcpClient.tool('memory/search', {
          query: userMessage,
          namespace: route.taskId,
          topK: 1,
        })

        if (result.results?.length > 0) {
          stream.markdown(result.results[0].content)
        }

      } catch (error) {
        stream.markdown(`**Error:** ${error.message}`)
      }
    }
  )

  // Register slash commands
  participant.followupProvider = {
    provideFollowups: (result, context, token) => [
      { prompt: 'Show agent status', label: 'Agent Status' },
      { prompt: 'Show memory', label: 'Memory' },
      { prompt: 'Show swarm status', label: 'Swarm Status' },
    ]
  }

  context.subscriptions.push(participant)
}
```

## Step 4 — Event Hooks (event-hooks.ts)

Wire VS Code events to Buddy hooks:

```typescript
export function registerEventHooks(
  context: vscode.ExtensionContext,
  mcpClient: MCPClient
): void {

  // File saved → post-edit hook
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(async (doc) => {
      await mcpClient.tool('hooks/post-edit', {
        file: doc.fileName,
        metadata: { language: doc.languageId }
      })
    })
  )

  // File about to be saved → pre-edit hook
  context.subscriptions.push(
    vscode.workspace.onWillSaveTextDocument(async (event) => {
      await mcpClient.tool('hooks/pre-edit', {
        file: event.document.fileName,
      })
    })
  )

  // Terminal command executed → post-command hook
  context.subscriptions.push(
    vscode.window.onDidCloseTerminal(async (terminal) => {
      await mcpClient.tool('hooks/post-command', {
        command: terminal.name,
      })
    })
  )
}
```

## Step 5 — Sidebar Panel (sidebar/panel.ts)

```typescript
export class BuddyDashboardPanel implements vscode.WebviewViewProvider {
  constructor(
    private readonly extensionUri: vscode.Uri,
    private mcpClient: MCPClient
  )

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri]
    }

    webviewView.webview.html = this.getHtml(webviewView.webview)

    // Handle messages from React UI
    webviewView.webview.onDidReceiveMessage(async (message) => {
      switch (message.command) {
        case 'getAgents':
          const agents = await this.mcpClient.tool('agent/list', {})
          webviewView.webview.postMessage({ command: 'agents', data: agents })
          break
        case 'getSwarmStatus':
          const swarm = await this.mcpClient.tool('swarm/status', {})
          webviewView.webview.postMessage({ command: 'swarm', data: swarm })
          break
        case 'getMemory':
          const memory = await this.mcpClient.tool('memory/list', {})
          webviewView.webview.postMessage({ command: 'memory', data: memory })
          break
      }
    })
  }
}
```

## Step 6 — Extension Entry (extension.ts)

```typescript
let mcpClient: MCPClient

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // Start MCP server
  mcpClient = new MCPClient()
  await mcpClient.start()

  // Register @buddy chat participant
  registerChatParticipant(context, mcpClient)

  // Register VS Code event hooks
  registerEventHooks(context, mcpClient)

  // Register sidebar panel
  const panel = new BuddyDashboardPanel(context.extensionUri, mcpClient)
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('buddy.dashboard', panel)
  )

  // Register commands
  context.subscriptions.push(
    vscode.commands.registerCommand('buddy.startMCP', () => mcpClient.start()),
    vscode.commands.registerCommand('buddy.stopMCP', () => mcpClient.stop()),
  )

  vscode.window.showInformationMessage('Buddy is ready! Type @buddy in Copilot Chat.')
}

export async function deactivate(): Promise<void> {
  await mcpClient?.stop()
}
```

## Building the Extension

```bash
cd src/extension

# Install VS Code extension tools
pnpm add -D @vscode/vsce webpack webpack-cli ts-loader

# Build
pnpm run build

# Package as .vsix
npx vsce package

# Install locally
code --install-extension buddy-0.1.0.vsix
```

## Testing Phase 14

1. Install extension in VS Code
2. Open Copilot Chat
3. Type: `@buddy build a hello world function`
4. Verify: agents spawn, task executes, result returned
5. Save a file → verify post-edit hook fires
6. Open sidebar → verify dashboard shows agents

## Acceptance Criteria

- [ ] Extension activates without errors
- [ ] MCP server starts when extension activates
- [ ] @buddy responds in Copilot Chat
- [ ] Tasks are routed to correct agents
- [ ] Swarm spawns for multi-agent tasks
- [ ] File save triggers post-edit hook
- [ ] Sidebar shows real agent/swarm/memory data
- [ ] Extension deactivates cleanly (MCP server stops)
- [ ] All tests pass

## You're Done!

Completing Phase 14 means Buddy is fully functional.

Full capability summary:
- @buddy in Copilot Chat → multi-agent task execution
- Automatic task routing to right agents
- Parallel swarm execution for complex tasks
- Persistent memory across sessions
- Self-learning from every task (SONA)
- Auto-triggered hooks on file save/edit
- Background workers (audit, testgap, docs, etc.)
- Security scanning and PII protection
- Local LLM fallback via Ollama
- Plugin system for extensibility
- Federation for multi-machine collaboration
