# Phase 8 — Intelligence / SONA + SPARC Orchestrator

## Goal
Build the self-learning intelligence layer (SONA) and the SPARC Orchestrator that drives
every plain-text user task through a 5-phase methodology automatically.

## SPARC Orchestrator (Added in Phase 8 Extension)

Inspired by Ruflo's `sparc-orchestrator.md` agent, the `SparcOrchestrator` class in
`src/intelligence/sparc-orchestrator.ts` drives features through 5 phases:

```
Phase 1 — Specification  → researcher agent
Phase 2 — Pseudocode     → architect agent
Phase 3 — Architecture   → architect agent
Phase 4 — Refinement     → coder + tester + security (parallel via Promise.all)
Phase 5 — Completion     → reviewer agent
```

Each phase:
- Reads prior phase artifacts from HybridBackend (shared namespace)
- Runs assigned agents via AgentManager
- Writes its artifact back to HybridBackend
- Evaluates a gate check (word-count threshold) before advancing
- Retries once if the gate fails

### Usage from Chat

```
@buddy build a C# JWT auth REST API
```

No `/spawn`, no `namespace=`, no explicit agent selection needed.
The orchestrator handles all of it automatically.

### Key File

```
src/intelligence/sparc-orchestrator.ts
```

Exports: `SparcOrchestrator`, `getSparcOrchestrator()`, `createSparcOrchestrator()`

### Gate Check Logic

| Phase | Minimum words in artifact | Retry on fail? |
|---|---|---|
| 1 Specification | 30 | Yes (once) |
| 2 Pseudocode | 20 | Yes (once) |
| 3 Architecture | 20 | Yes (once) |
| 4 Refinement | 20 | Yes (once) |
| 5 Completion | 10 | Yes (once) |

---

## Dependencies

```bash
pnpm add agentdb
```

> `agentdb` provides HNSW search, 9 RL algorithms, ReasoningBank, and episodic Reflexion
> out of the box. Same package Ruflo uses internally. No custom HNSW needed.
> LanceDB (Phase 6) handles long-term agent memory. agentdb handles SONA pattern learning.

## What You're Building

```
src/intelligence/
├── sona-manager.ts       ← thin orchestrator, calls agentdb ReasoningBank
├── trajectory-tracker.ts ← records steps per agent action
├── moe-router.ts         ← picks best model/agent per task type
└── types.ts
```

## What SONA Does (Simple Explanation)

```
SONA = Self-Optimizing Neural Architecture

Every time an agent does something:
  1. SONA records it (trajectory)
  2. When task ends: SONA marks it success/failure
  3. SONA extracts the pattern: "what actions led to success?"
  4. Next similar task: SONA finds matching pattern
  5. Agent gets hint: "last time this worked: do X before Y"
```

## Step 1 — Types (types.ts)

```typescript
interface Trajectory {
  id: string
  sessionId: string
  agentId: string
  agentType: AgentType
  startedAt: Date
  endedAt?: Date
  steps: TrajectoryStep[]
  context: Record<string, unknown>
  verdict?: 'success' | 'failure' | 'partial'
  metrics?: TrajectoryMetrics
}

interface TrajectoryStep {
  id: string
  action: string          // what the agent did
  observation?: string    // what happened as a result
  reward?: number         // -1 to 1 (negative = bad, positive = good)
  timestamp: Date
  metadata?: Record<string, unknown>
}

interface TrajectoryMetrics {
  totalSteps: number
  duration: number
  avgStepDuration: number
  tokensUsed?: number
  learningTriggered: boolean
}

interface Pattern {
  id: string
  embedding: number[]     // vector representation of the pattern
  content: string         // human-readable description
  category: string        // e.g. 'auth', 'testing', 'refactor'
  confidence: number      // 0-1, how reliable this pattern is
  usageCount: number
  successRate: number
  createdAt: Date
  lastUsed: Date
}

interface ReasoningChain {
  id: string
  problem: string
  steps: string[]
  conclusion: string
  confidence: number
  usageCount: number
}
```

## Step 2 — Trajectory Tracker (trajectory-tracker.ts)

Records every agent action:

```typescript
class TrajectoryTracker {
  private trajectories: Map<string, Trajectory>

  // Start recording
  begin(agentId: string, agentType: AgentType, context?: Record<string, unknown>): string

  // Record an action
  step(trajectoryId: string, action: string, options?: {
    observation?: string
    reward?: number
    metadata?: Record<string, unknown>
  }): void

  // Add context mid-trajectory
  addContext(trajectoryId: string, context: Record<string, unknown>): void

  // End recording and trigger learning
  end(trajectoryId: string, verdict: 'success' | 'failure' | 'partial'): Trajectory

  get(id: string): Trajectory | undefined
  list(filter?: { agentType?: AgentType; verdict?: string }): Trajectory[]
}
```

## Step 3 — Pattern Learner (pattern-learner.ts)

Extracts patterns from completed trajectories:

```typescript
class PatternLearner {
  constructor(
    private embeddingService: EmbeddingService,
    private memoryBackend: HybridBackend
  )

  // Learn from a completed trajectory
  async learn(trajectory: Trajectory): Promise<Pattern[]>

  // Find patterns similar to current task
  async findSimilar(task: string, topK?: number): Promise<Pattern[]>

  // Update pattern confidence based on new outcome
  async updatePattern(patternId: string, success: boolean): Promise<void>

  // Get all patterns for a category
  async getByCategory(category: string): Promise<Pattern[]>
}
```

How learning works:
```typescript
async learn(trajectory: Trajectory): Promise<Pattern[]> {
  if (trajectory.verdict !== 'success') return []

  // Extract successful action sequences
  const successfulSteps = trajectory.steps.filter(s => (s.reward || 0) > 0)

  // Create pattern description
  const patternText = successfulSteps.map(s => s.action).join(' → ')

  // Embed the pattern
  const embedding = await embeddingService.embed(patternText)

  // Store as pattern in memory
  const pattern: Pattern = {
    id: generateId(),
    embedding,
    content: patternText,
    category: inferCategory(trajectory),
    confidence: 0.7,
    usageCount: 1,
    successRate: 1.0,
    createdAt: new Date(),
    lastUsed: new Date(),
  }

  await memoryBackend.store({
    id: pattern.id,
    content: pattern.content,
    type: 'pattern',
    embedding: pattern.embedding,
    namespace: 'sona-patterns',
    timestamp: new Date(),
    metadata: { pattern },
  })

  return [pattern]
}
```

## Step 4 — MoE Router (moe-router.ts)

Mixture of Experts — routes each task to the best model/agent:

```typescript
class MoERouter {
  private experts: Map<string, ExpertConfig>

  // Register an expert (agent type + model combination)
  registerExpert(name: string, config: ExpertConfig): void

  // Route task to best expert based on task type and history
  async route(task: string, taskType: TaskType): Promise<ExpertConfig>

  // Record outcome for learning
  recordOutcome(expertName: string, taskType: TaskType, success: boolean): void
}

interface ExpertConfig {
  agentType: AgentType
  model: string           // e.g. 'gpt-4o', 'ollama/codellama'
  specialization: string[] // task types this expert is good at
  avgSuccessRate: number
  avgLatency: number
}
```

## Step 5 — Reasoning Bank (reasoning-bank.ts)

Stores and retrieves reusable reasoning chains:

```typescript
class ReasoningBank {
  constructor(
    private embeddingService: EmbeddingService,
    private memoryBackend: HybridBackend
  )

  // Store a reasoning chain
  async store(chain: ReasoningChain): Promise<void>

  // Find similar reasoning chains for a problem
  async findSimilar(problem: string, topK?: number): Promise<ReasoningChain[]>

  // Update usage count and confidence
  async recordUsage(chainId: string, success: boolean): Promise<void>
}
```

## Step 6 — Persistent SONA (persistent-sona.ts)

Saves SONA state to disk so learning survives restarts:

```typescript
class PersistentSONAState {
  private statePath: string  // '.buddy/intelligence/sona-state.json'

  async save(state: SONAState): Promise<void>
  async load(): Promise<SONAState | null>
  async clear(): Promise<void>
}
```

## Step 7 — SONA Manager (sona-manager.ts)

Main entry point:

```typescript
class SONAManager {
  constructor(
    private tracker: TrajectoryTracker,
    private learner: PatternLearner,
    private moeRouter: MoERouter,
    private reasoningBank: ReasoningBank,
    private persistentState: PersistentSONAState
  )

  // Called when agent starts a task
  async beginTrajectory(agentId: string, agentType: AgentType, context?: object): Promise<string>

  // Called for each agent action
  async recordStep(trajectoryId: string, action: string, options?: object): Promise<void>

  // Called when task completes
  async endTrajectory(trajectoryId: string, verdict: 'success' | 'failure' | 'partial'): Promise<void>

  // Get relevant patterns for a task (called before agent starts)
  async getContext(task: string): Promise<string>

  // Force a learning cycle
  async forceLearn(): Promise<void>

  getStats(): SONAStats
}
```

## Wire into MCP Tools

Update `sona-tools.ts` handlers to use real SONAManager:

```typescript
// sona/trajectory/begin
handler: async (input, ctx) => {
  const id = await sonaManager.beginTrajectory(
    ctx.sessionId,
    input.agentType || 'coder',
    input.context
  )
  return { trajectoryId: id }
}

// sona/pattern/find
handler: async (input, ctx) => {
  const patterns = await patternLearner.findSimilar(input.query, input.topK)
  return { patterns }
}
```

## Wire into Agent System

In `agent-runner.ts`, wrap every task with SONA:

```typescript
async function executeTask(task, agentType) {
  // Start trajectory
  const trajectoryId = await sonaManager.beginTrajectory(agentId, agentType)

  // Get relevant patterns from past
  const context = await sonaManager.getContext(task.description)

  try {
    // Record step: starting task
    await sonaManager.recordStep(trajectoryId, `starting: ${task.description}`)

    // Execute with LLM (include past patterns as context)
    const result = await provider.complete({
      system: systemPrompt,
      context: context,  // ← SONA patterns injected here
      task: task.description
    })

    // Record step: completed
    await sonaManager.recordStep(trajectoryId, 'completed', { reward: 0.9 })

    // End trajectory as success
    await sonaManager.endTrajectory(trajectoryId, 'success')

    return result
  } catch (error) {
    await sonaManager.recordStep(trajectoryId, `error: ${error.message}`, { reward: -0.5 })
    await sonaManager.endTrajectory(trajectoryId, 'failure')
    throw error
  }
}
```

## Testing Phase 8

```typescript
// Record a trajectory
const id = await sonaManager.beginTrajectory('agent-001', 'coder', { task: 'login' })
await sonaManager.recordStep(id, 'analyzed requirements', { reward: 0.3 })
await sonaManager.recordStep(id, 'wrote JWT helper', { reward: 0.8 })
await sonaManager.recordStep(id, 'added input validation', { reward: 0.9 })
await sonaManager.endTrajectory(id, 'success')

// Pattern should be learned
const patterns = await patternLearner.findSimilar('implement authentication')
assert(patterns.length > 0)
assert(patterns[0].content.includes('JWT'))

// Context injection
const context = await sonaManager.getContext('build login feature')
assert(context.includes('JWT'))  // past pattern surfaced
```

## Acceptance Criteria

- [ ] Trajectories recorded correctly
- [ ] Patterns extracted from successful trajectories
- [ ] Pattern search returns semantically relevant results
- [ ] SONA state persists across restarts
- [ ] Agent runner uses SONA context before executing
- [ ] MoE router selects best expert per task type
- [ ] ReasoningBank stores and retrieves chains
- [ ] All sona/* MCP tools use real SONAManager
- [ ] All tests pass

## Next Phase

Once Phase 8 is complete → [Phase 9: Hooks + Workers](phase-09-hooks.md)
