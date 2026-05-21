# Phase 4 — Agent System

## Goal
Build the agent system where each agent is a spawnable Node.js child process with a specific role and capabilities.

## What You're Building

```
src/agents/
├── agent-manager.ts
├── agent-process.ts
├── agent-pool.ts
├── agent-lifecycle.ts
├── agent-runner.ts       ← the actual agent process script
├── types/
│   ├── coder.ts
│   ├── tester.ts
│   ├── reviewer.ts
│   ├── architect.ts
│   ├── security.ts
│   ├── devops.ts
│   ├── researcher.ts
│   ├── docs.ts
│   ├── frontend.ts
│   └── backend.ts
└── types.ts
```

## How Agents Work

```
AgentManager.spawn('coder', task)
    │
    ▼
Node.js child_process.fork('agent-runner.ts', ['--type', 'coder'])
    │
    ▼
New process starts with:
  - Agent type: coder
  - Memory namespace: task-specific
  - Provider: Copilot/OpenAI
  - Task: assigned work
    │
    ▼
Agent executes task using LLM provider
    │
    ▼
Agent writes results to shared memory
    │
    ▼
Agent sends completion message to parent
    │
    ▼
AgentManager receives result, updates TaskTracker
```

## Step 1 — Types (types.ts)

```typescript
type AgentType = 'coder' | 'tester' | 'reviewer' | 'architect' |
                 'security' | 'devops' | 'researcher' | 'docs' |
                 'frontend' | 'backend'

type AgentStatus = 'idle' | 'busy' | 'error' | 'terminated'

type AgentRole = 'coordinator' | 'worker' | 'specialist'

interface AgentConfig {
  id: string
  type: AgentType
  role: AgentRole
  task?: string
  namespace?: string
  maxTokens?: number
  provider?: string
  metadata?: Record<string, unknown>
}

interface AgentState {
  id: string
  type: AgentType
  status: AgentStatus
  role: AgentRole
  currentTask?: string
  namespace?: string
  startedAt: Date
  lastActivityAt: Date
  completedTasks: number
  failedTasks: number
  totalTokensUsed: number
  pid?: number
}

interface AgentMessage {
  type: 'task' | 'result' | 'error' | 'status' | 'memory' | 'terminate'
  agentId: string
  payload: unknown
  timestamp: Date
}
```

## Step 2 — Agent Runner (agent-runner.ts)

This is the script that runs IN the child process:

```typescript
// agent-runner.ts — runs as child process
const agentType = process.argv[2]  // e.g. 'coder'
const agentId = process.argv[3]
const namespace = process.argv[4]

// Listen for tasks from parent
process.on('message', async (message: AgentMessage) => {
  if (message.type === 'task') {
    const result = await executeTask(message.payload, agentType)
    process.send({ type: 'result', agentId, payload: result })
  }
  if (message.type === 'terminate') {
    process.exit(0)
  }
})

async function executeTask(task: unknown, type: AgentType) {
  // 1. Load agent system prompt for this type
  const systemPrompt = getSystemPrompt(type)

  // 2. Retrieve relevant memories
  const memories = await memoryClient.search(task.description, namespace)

  // 3. Call LLM provider with task + memories + system prompt
  const result = await provider.complete({
    system: systemPrompt,
    context: memories,
    task: task.description
  })

  // 4. Store result in memory
  await memoryClient.store(result, namespace)

  return result
}
```

## Step 3 — Agent System Prompts (types/*.ts)

Each agent type has a specialized system prompt:

### coder.ts
```typescript
export const CODER_SYSTEM_PROMPT = `
You are a specialized coding agent. Your job is to write clean,
efficient, well-tested code. You follow best practices, add proper
error handling, and write readable code with minimal comments.
Focus only on implementation. Do not write tests unless asked.
`

export const CODER_CAPABILITIES = [
  'implement features',
  'fix bugs',
  'refactor code',
  'write functions and classes',
  'add error handling',
]
```

### tester.ts
```typescript
export const TESTER_SYSTEM_PROMPT = `
You are a specialized testing agent. Your job is to write
comprehensive tests. You write unit tests, integration tests,
and identify edge cases. You use the project's existing test framework.
`
```

### reviewer.ts, architect.ts, security.ts, devops.ts, researcher.ts, docs.ts, frontend.ts, backend.ts
— each has its own focused system prompt and capabilities list

## Step 4 — Agent Process (agent-process.ts)

Wrapper around Node.js child process:

```typescript
class AgentProcess {
  private process: ChildProcess
  private state: AgentState

  constructor(config: AgentConfig)

  async start(): Promise<void>
  async sendTask(task: unknown): Promise<unknown>
  async terminate(): Promise<void>
  getState(): AgentState
  isAlive(): boolean

  // Events
  on('result', handler)
  on('error', handler)
  on('exit', handler)
}
```

## Step 5 — Agent Pool (agent-pool.ts)

```typescript
class AgentPool {
  private agents: Map<string, AgentProcess>
  private maxAgents: number  // default 20

  async acquire(type: AgentType): Promise<AgentProcess>
  release(agentId: string): void
  getIdle(type: AgentType): AgentProcess | undefined
  getAll(): AgentProcess[]
  getByType(type: AgentType): AgentProcess[]
  size(): number
  idleCount(): number
  busyCount(): number
}
```

Pool behavior:
- Reuse idle agents instead of spawning new ones
- Spawn new agent if no idle agent of that type available
- Kill oldest idle agent if pool is full

## Step 6 — Agent Lifecycle (agent-lifecycle.ts)

State machine:
```
spawning → idle → busy → idle (loop)
                       → error → terminated
                  idle → terminated
```

```typescript
class AgentLifecycle {
  transition(agentId: string, newStatus: AgentStatus): void
  canTransition(from: AgentStatus, to: AgentStatus): boolean
  getHistory(agentId: string): AgentStatus[]
}
```

## Step 7 — Agent Manager (agent-manager.ts)

Main entry point for the agent system:

```typescript
class AgentManager {
  constructor(
    private pool: AgentPool,
    private lifecycle: AgentLifecycle,
    private memoryClient: MemoryClient,
    private providerManager: ProviderManager
  )

  async spawn(type: AgentType, task?: string, options?: SpawnOptions): Promise<AgentState>
  async terminate(agentId: string): Promise<void>
  async terminateAll(): Promise<void>
  async assignTask(agentId: string, task: string): Promise<unknown>
  getAgent(agentId: string): AgentState | undefined
  listAgents(): AgentState[]
  getMetrics(): AgentMetrics
}
```

## Wire into MCP Tools

Update `agent-tools.ts` handlers:

```typescript
// agent/spawn handler
handler: async (input, ctx) => {
  const state = await agentManager.spawn(input.agentType, input.task, {
    namespace: input.namespace,
    maxTokens: input.maxTokens,
  })
  return state
}

// agent/terminate handler
handler: async (input, ctx) => {
  await agentManager.terminate(input.agentId)
  return { terminated: true, agentId: input.agentId }
}
```

## Testing Phase 4

```typescript
// Spawn a coder agent
const agent = await agentManager.spawn('coder')
assert(agent.status === 'idle')
assert(agent.type === 'coder')

// Assign a task
const result = await agentManager.assignTask(agent.id, 'write a hello world function')
assert(result !== null)

// Terminate
await agentManager.terminate(agent.id)
assert(agentManager.getAgent(agent.id)?.status === 'terminated')

// Pool reuse
const a1 = await agentManager.spawn('tester')
await agentManager.assignTask(a1.id, 'task 1')
// a1 goes back to idle
const a2 = await agentManager.spawn('tester')
assert(a1.id === a2.id) // same agent reused from pool
```

## Acceptance Criteria

- [ ] All 10 agent types spawn correctly
- [ ] Agents execute tasks using LLM provider
- [ ] Agent pool reuses idle agents
- [ ] Agent lifecycle state machine works correctly
- [ ] agent/spawn MCP tool uses real AgentManager
- [ ] agent/list returns real running agents
- [ ] agent/terminate stops the process
- [ ] Agents write results to memory
- [ ] All tests pass

## Next Phase

Once Phase 4 is complete → [Phase 5: Swarm Coordinator](phase-05-swarm.md)
