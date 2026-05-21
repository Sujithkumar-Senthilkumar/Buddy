# Phase 2 — MCP Tools

## Goal
Build all 11 MCP tool groups that form the API surface of Buddy.

## What You're Building

```
src/tools/
├── agent-tools.ts
├── swarm-tools.ts
├── memory-tools.ts
├── config-tools.ts
├── hooks-tools.ts
├── task-tools.ts
├── system-tools.ts
├── session-tools.ts
├── worker-tools.ts
├── sona-tools.ts
├── federation-tools.ts
└── index.ts
```

## How MCP Tools Work

Each tool is an object with:
```typescript
{
  name: 'agent/spawn',           // tool identifier
  description: 'Spawn an agent', // shown to AI
  inputSchema: { ... },          // zod/JSON schema
  handler: async (input, ctx) => { ... }, // actual logic
  category: 'agent',
  tags: ['agent', 'lifecycle']
}
```

The AI (Copilot) sees the name + description + schema.
It calls the tool with arguments.
The handler runs and returns a result.

## Tool Group 1 — Agent Tools (agent-tools.ts)

| Tool | Description |
|---|---|
| `agent/spawn` | Spawn a new agent of given type |
| `agent/list` | List all running agents |
| `agent/terminate` | Stop an agent |
| `agent/status` | Get agent status and metrics |

### agent/spawn input schema
```typescript
{
  agentType: 'coder' | 'tester' | 'reviewer' | 'architect' |
             'security' | 'devops' | 'researcher' | 'docs' |
             'frontend' | 'backend',
  task?: string,        // task to assign immediately
  namespace?: string,   // memory namespace
  maxTokens?: number,   // token budget
  metadata?: object
}
```

## Tool Group 2 — Swarm Tools (swarm-tools.ts)

| Tool | Description |
|---|---|
| `swarm/init` | Initialize a swarm with topology |
| `swarm/status` | Get swarm status, agents, metrics |
| `swarm/scale` | Scale agents up or down |

### swarm/init input schema
```typescript
{
  topology: 'hierarchical' | 'mesh' | 'adaptive' | 'collective' | 'hierarchical-mesh',
  maxAgents: number,  // default 15
  config?: {
    communicationProtocol: 'direct' | 'message-bus' | 'pubsub',
    consensusMechanism: 'majority' | 'unanimous' | 'weighted' | 'none',
    failureHandling: 'retry' | 'failover' | 'ignore',
    loadBalancing: boolean,
    autoScaling: boolean
  }
}
```

## Tool Group 3 — Memory Tools (memory-tools.ts)

| Tool | Description |
|---|---|
| `memory/store` | Store a memory entry |
| `memory/search` | Semantic search memories |
| `memory/list` | List memories by filter |
| `memory/delete` | Delete a memory |

### memory/store input schema
```typescript
{
  content: string,      // what to remember
  namespace?: string,   // group memories (e.g. 'login-feature')
  agentId?: string,     // which agent stored this
  type?: 'fact' | 'decision' | 'code' | 'error' | 'pattern',
  metadata?: object
}
```

### memory/search input schema
```typescript
{
  query: string,        // natural language search
  namespace?: string,   // filter by namespace
  topK?: number,        // how many results (default 5)
  threshold?: number    // similarity threshold (default 0.7)
}
```

## Tool Group 4 — Config Tools (config-tools.ts)

| Tool | Description |
|---|---|
| `config/load` | Load Buddy config |
| `config/save` | Save config changes |
| `config/validate` | Validate config schema |

## Tool Group 5 — Hooks Tools (hooks-tools.ts)

| Tool | Description |
|---|---|
| `hooks/pre-edit` | Fire before file edit |
| `hooks/post-edit` | Fire after file edit |
| `hooks/pre-command` | Fire before command |
| `hooks/post-command` | Fire after command |
| `hooks/route` | Route a task via hooks |
| `hooks/explain` | Explain what a hook does |
| `hooks/metrics` | Get hook execution metrics |
| `hooks/list` | List all registered hooks |

## Tool Group 6 — Task Tools (task-tools.ts)

| Tool | Description |
|---|---|
| `tasks/create` | Create a new task |
| `tasks/list` | List tasks by status |
| `tasks/status` | Get task status |
| `tasks/cancel` | Cancel a task |
| `tasks/assign` | Assign task to agent |
| `tasks/update` | Update task progress |
| `tasks/dependencies` | Get task dependency graph |
| `tasks/results` | Get task results |

### tasks/create input schema
```typescript
{
  description: string,
  type?: 'code' | 'test' | 'review' | 'research' | 'docs' | 'deploy',
  priority?: 'low' | 'medium' | 'high' | 'critical',
  assignTo?: string,    // agent type or ID
  dependencies?: string[], // task IDs this depends on
  deadline?: string,
  metadata?: object
}
```

## Tool Group 7 — System Tools (system-tools.ts)

| Tool | Description |
|---|---|
| `system/status` | Overall system status |
| `system/metrics` | Performance metrics |
| `system/health` | Health check |
| `system/info` | Server info (version, platform) |

## Tool Group 8 — Session Tools (session-tools.ts)

| Tool | Description |
|---|---|
| `session/save` | Save current session state |
| `session/restore` | Restore a saved session |
| `session/list` | List saved sessions |

## Tool Group 9 — Worker Tools (worker-tools.ts)

| Tool | Description |
|---|---|
| `worker/dispatch` | Dispatch a background worker |
| `worker/status` | Get worker status |
| `worker/cancel` | Cancel a worker |
| `worker/triggers` | List auto-trigger conditions |
| `worker/detect-triggers` | Check if any triggers fire |
| `worker/results` | Get worker results |
| `worker/stats` | Worker performance stats |

## Tool Group 10 — SONA Tools (sona-tools.ts)

| Tool | Description |
|---|---|
| `sona/trajectory/begin` | Start recording a trajectory |
| `sona/trajectory/step` | Record an action step |
| `sona/trajectory/context` | Add context to trajectory |
| `sona/trajectory/end` | End trajectory, trigger learning |
| `sona/trajectory/list` | List trajectories |
| `sona/pattern/find` | Find similar past patterns |
| `sona/lora/apply-micro` | Apply micro-LoRA adaptation |
| `sona/force-learn` | Force a learning cycle |
| `sona/stats` | SONA statistics |
| `sona/enabled` | Enable/disable SONA |

## Tool Group 11 — Federation Tools (federation-tools.ts)

| Tool | Description |
|---|---|
| `federation/status` | Federation hub status |
| `federation/spawn-ephemeral` | Spawn ephemeral remote agent |
| `federation/terminate-ephemeral` | Terminate ephemeral agent |
| `federation/list-ephemeral` | List ephemeral agents |
| `federation/register-swarm` | Register with remote swarm |
| `federation/broadcast` | Broadcast message to peers |
| `federation/propose` | Propose consensus vote |
| `federation/vote` | Cast consensus vote |

## index.ts — getAllTools()

```typescript
export function getAllTools(): MCPTool[] {
  return [
    ...agentTools,
    ...swarmTools,
    ...memoryTools,
    ...configTools,
    ...hooksTools,
    ...taskTools,
    ...systemTools,
    ...sessionTools,
    ...workerTools,
    ...sonaTools,
    ...federationTools,
  ]
}
```

## Important Notes

- In Phase 2, tool handlers return **stub responses** (mock data)
- Real implementations come in later phases when those systems are built
- Example: `agent/spawn` in Phase 2 returns a fake agent ID
- In Phase 4, `agent/spawn` gets wired to the real Agent System

This is intentional — it lets you test the MCP layer independently.

## Testing Phase 2

```bash
# Start server
npx tsx src/mcp/server-entry.ts --transport http --port 3000

# List all tools (should show all 11 groups)
curl -X POST http://localhost:3000/rpc \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

# Call agent/spawn (stub response)
curl -X POST http://localhost:3000/rpc \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"agent/spawn","arguments":{"agentType":"coder"}}}'

# Call memory/store
curl -X POST http://localhost:3000/rpc \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"memory/store","arguments":{"content":"test memory","namespace":"test"}}}'
```

## Acceptance Criteria

- [ ] All 11 tool groups registered
- [ ] tools/list returns all tools with correct schemas
- [ ] Each tool callable and returns stub response
- [ ] Input validation works (bad input returns error)
- [ ] All tests pass

## Next Phase

Once Phase 2 is complete → [Phase 3: Router](phase-03-router.md)
