# Phase 3 — Router + Task System

## Goal
Build the router that reads a task description and decides which agent(s) should handle it, plus the task queue system.

## What You're Building

```
src/router/
├── router.ts
├── pattern-matcher.ts
├── bandit.ts
├── task-queue.ts
├── task-tracker.ts
└── types.ts
```

## How the Router Works

```
Input: "build a login feature with tests"
         │
         ▼
Pattern Matcher
  checks keywords:
  "build" → coder
  "tests" → tester
  both found → needs swarm [coder, tester]
         │
         ▼
Bandit Algorithm
  checks history:
  "last 10 times coder handled login tasks → 90% success"
  "last 10 times tester handled test tasks → 85% success"
  confirms: [coder, tester]
         │
         ▼
Output: {
  agents: ['coder', 'tester'],
  useSwarm: true,
  topology: 'hierarchical',
  confidence: 0.87,
  reason: 'build+tests pattern matched'
}
```

## Step 1 — Types (types.ts)

```typescript
interface RouteResult {
  agents: AgentType[]
  useSwarm: boolean
  topology?: SwarmTopology
  confidence: number
  reason: string
  taskId: string
}

interface Task {
  id: string
  description: string
  type: TaskType
  status: 'pending' | 'routing' | 'assigned' | 'running' | 'done' | 'failed'
  priority: 'low' | 'medium' | 'high' | 'critical'
  assignedAgents: string[]
  createdAt: Date
  startedAt?: Date
  completedAt?: Date
  result?: unknown
  error?: string
  metadata?: Record<string, unknown>
}

type AgentType = 'coder' | 'tester' | 'reviewer' | 'architect' |
                 'security' | 'devops' | 'researcher' | 'docs' |
                 'frontend' | 'backend'

type TaskType = 'code' | 'test' | 'review' | 'research' |
                'docs' | 'deploy' | 'security' | 'general'
```

## Step 2 — Pattern Matcher (pattern-matcher.ts)

Define agent capabilities and task patterns:

```typescript
const AGENT_CAPABILITIES = {
  coder:      ['implement', 'create', 'build', 'write', 'add', 'fix', 'refactor'],
  tester:     ['test', 'spec', 'coverage', 'unit test', 'integration', 'e2e'],
  reviewer:   ['review', 'audit', 'check', 'validate', 'quality'],
  architect:  ['design', 'architect', 'structure', 'plan', 'system'],
  security:   ['security', 'vulnerability', 'cve', 'injection', 'auth'],
  devops:     ['deploy', 'docker', 'ci', 'cd', 'pipeline', 'infrastructure'],
  researcher: ['research', 'find', 'search', 'explore', 'analyze'],
  docs:       ['document', 'docs', 'readme', 'comment', 'explain'],
  frontend:   ['ui', 'frontend', 'component', 'react', 'css', 'style'],
  backend:    ['api', 'endpoint', 'server', 'database', 'backend'],
}

// Multi-agent patterns (tasks that need a swarm)
const SWARM_PATTERNS = [
  { pattern: /build.*(with tests|and test)/i,   agents: ['coder', 'tester'] },
  { pattern: /full.*(feature|system|app)/i,      agents: ['coder', 'tester', 'reviewer'] },
  { pattern: /secure.*(api|endpoint|auth)/i,     agents: ['coder', 'security'] },
  { pattern: /review.*(and fix|then fix)/i,      agents: ['reviewer', 'coder'] },
  { pattern: /deploy.*(with|and)/i,              agents: ['devops', 'tester'] },
]

function matchAgents(task: string): AgentType[]
function needsSwarm(task: string): boolean
function suggestTopology(agentCount: number): SwarmTopology
```

## Step 3 — Bandit Algorithm (bandit.ts)

Multi-armed bandit learns which agent performs best for which task type.

```typescript
class RouterBandit {
  // Tracks: agent → task_type → { successes, failures, avgDuration }
  private stats: Map<string, AgentStats>

  // UCB1 algorithm: balance exploration vs exploitation
  selectBestAgent(taskType: TaskType, candidates: AgentType[]): AgentType

  // Called when task completes
  recordOutcome(agentType: AgentType, taskType: TaskType, success: boolean, duration: number): void

  // Get confidence score for agent+task combination
  getConfidence(agentType: AgentType, taskType: TaskType): number

  // Persist stats to disk (so learning survives restarts)
  save(): void
  load(): void
}
```

UCB1 formula:
```
score = (successes / total) + sqrt(2 * ln(totalTrials) / agentTrials)
```
Higher score = more likely to be selected.

## Step 4 — Task Queue (task-queue.ts)

```typescript
class TaskQueue {
  private queue: Task[]
  private processing: Map<string, Task>

  enqueue(task: Task): void
  dequeue(): Task | undefined
  peek(): Task | undefined
  getByPriority(): Task[]
  size(): number
  clear(): void
}
```

Priority order: critical → high → medium → low

## Step 5 — Task Tracker (task-tracker.ts)

```typescript
class TaskTracker {
  private tasks: Map<string, Task>

  create(description: string, options?: Partial<Task>): Task
  update(id: string, updates: Partial<Task>): void
  get(id: string): Task | undefined
  list(filter?: { status?: string; type?: string }): Task[]
  complete(id: string, result: unknown): void
  fail(id: string, error: string): void
  cancel(id: string): void
}
```

## Step 6 — Main Router (router.ts)

```typescript
class Router {
  constructor(
    private patternMatcher: PatternMatcher,
    private bandit: RouterBandit,
    private taskTracker: TaskTracker,
    private taskQueue: TaskQueue
  )

  // Main entry point
  async route(description: string, options?: RouteOptions): Promise<RouteResult>

  // Route and immediately enqueue
  async routeAndEnqueue(description: string): Promise<Task>

  // Get routing stats
  getStats(): RouterStats
}
```

## Wire into MCP Tools

Update `task-tools.ts` handlers to use real TaskTracker:

```typescript
// tasks/create handler
handler: async (input) => {
  const task = taskTracker.create(input.description, {
    type: input.type,
    priority: input.priority,
  })
  const route = await router.route(input.description)
  taskTracker.update(task.id, { assignedAgents: route.agents })
  return task
}
```

## Testing Phase 3

```typescript
// Test pattern matching
const result = router.route("build a login feature with tests")
assert(result.agents.includes('coder'))
assert(result.agents.includes('tester'))
assert(result.useSwarm === true)

// Test single agent routing
const result2 = router.route("write unit tests for auth.ts")
assert(result2.agents[0] === 'tester')
assert(result2.useSwarm === false)

// Test bandit learning
bandit.recordOutcome('coder', 'code', true, 1200)
bandit.recordOutcome('coder', 'code', true, 900)
const best = bandit.selectBestAgent('code', ['coder', 'backend'])
assert(best === 'coder') // coder has better track record
```

## Acceptance Criteria

- [ ] Pattern matcher correctly identifies agent types from task descriptions
- [ ] Multi-agent tasks correctly trigger swarm flag
- [ ] Bandit algorithm learns from outcomes and improves routing
- [ ] Task queue respects priority order
- [ ] Task tracker persists state
- [ ] tasks/create MCP tool uses real router
- [ ] Bandit stats persist across server restarts
- [ ] All tests pass

## Next Phase

Once Phase 3 is complete → [Phase 4: Agent System](phase-04-agents.md)
