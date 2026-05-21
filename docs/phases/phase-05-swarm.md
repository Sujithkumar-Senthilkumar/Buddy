# Phase 5 — Swarm Coordinator ✅ DONE

## Goal
Build the swarm system that coordinates multiple agents working together in parallel with different topology shapes and consensus mechanisms.

## What You're Building

```
src/swarm/
├── swarm-coordinator.ts
├── queen-coordinator.ts
├── topology-manager.ts
├── message-bus.ts
├── agent-pool.ts
├── consensus/
│   ├── majority.ts
│   ├── raft.ts
│   └── gossip.ts
└── types.ts
```

## How the Swarm Works

```
swarm/init called with topology: 'hierarchical', maxAgents: 3
    │
    ▼
TopologyManager creates structure:
    Queen Agent (coordinator)
    ├── Coder Agent (worker)
    ├── Tester Agent (worker)
    └── Security Agent (worker)
    │
    ▼
Queen assigns tasks to workers via MessageBus
    │
    ▼
Workers execute in PARALLEL (not sequential)
    │
    ▼
Workers report results back to Queen via MessageBus
    │
    ▼
Consensus check: majority agree results are valid
    │
    ▼
Queen merges results and returns final output
```

## Step 1 — Types (types.ts)

```typescript
type SwarmTopology = 'hierarchical' | 'mesh' | 'adaptive' | 'collective' | 'hierarchical-mesh'
type SwarmStatus = 'initializing' | 'active' | 'scaling' | 'degraded' | 'stopped'
type ConsensusAlgorithm = 'majority' | 'raft' | 'gossip' | 'byzantine' | 'none'

interface SwarmConfig {
  topology: SwarmTopology
  maxAgents: number
  consensusAlgorithm: ConsensusAlgorithm
  communicationProtocol: 'direct' | 'message-bus' | 'pubsub'
  failureHandling: 'retry' | 'failover' | 'ignore'
  loadBalancing: boolean
  autoScaling: boolean
}

interface SwarmState {
  swarmId: string
  status: SwarmStatus
  config: SwarmConfig
  agents: SwarmAgent[]
  createdAt: Date
  lastActivityAt: Date
  metrics: SwarmMetrics
}

interface SwarmAgent {
  id: string
  type: AgentType
  role: 'queen' | 'worker' | 'specialist'
  status: 'active' | 'idle' | 'busy' | 'error'
  connections: string[]  // IDs of connected agents
}

interface SwarmMessage {
  id: string
  from: string      // agent ID
  to: string        // agent ID or 'broadcast'
  type: 'task' | 'result' | 'status' | 'vote' | 'heartbeat'
  payload: unknown
  timestamp: Date
}
```

## Step 2 — Message Bus (message-bus.ts)

The communication backbone between agents in a swarm:

```typescript
class MessageBus extends EventEmitter {
  private queues: Map<string, SwarmMessage[]>  // per-agent queues
  private subscribers: Map<string, Set<string>> // topic → agent IDs

  // Send message to specific agent
  send(message: SwarmMessage): void

  // Broadcast to all agents in swarm
  broadcast(from: string, payload: unknown): void

  // Subscribe agent to a topic
  subscribe(agentId: string, topic: string): void

  // Get pending messages for an agent
  receive(agentId: string): SwarmMessage[]

  // Clear messages for an agent
  clear(agentId: string): void

  getStats(): { totalMessages: number; pendingMessages: number }
}
```

## Step 3 — Topology Manager (topology-manager.ts)

Defines how agents are connected to each other:

### Hierarchical
```
Queen
├── Worker 1
├── Worker 2
└── Worker 3
```
Best for: structured tasks with clear subtasks

### Mesh
```
Agent 1 ←→ Agent 2
   ↕           ↕
Agent 3 ←→ Agent 4
```
Best for: collaborative tasks where all agents need to share info

### Adaptive
Starts hierarchical, switches to mesh if queen becomes bottleneck.

### Collective
All agents are equal, no queen. Decisions by consensus.

### Hierarchical-Mesh (default)
Queen at top, workers in mesh below:
```
Queen
├── Worker 1 ←→ Worker 2
└── Worker 3 ←→ Worker 4
```

```typescript
class TopologyManager {
  createTopology(type: SwarmTopology, agents: SwarmAgent[]): TopologyGraph
  getConnections(agentId: string): string[]
  addAgent(agent: SwarmAgent): void
  removeAgent(agentId: string): void
  rebalance(): void  // called when agents join/leave
  getDepth(): number
  getFanout(): number
}
```

## Step 4 — Consensus (consensus/)

### majority.ts
Simple majority vote:
```typescript
class MajorityConsensus {
  // Returns true if > 50% of agents agree
  async reach(swarmId: string, proposal: unknown, agents: string[]): Promise<boolean>
}
```

### raft.ts
Leader-based consensus (more reliable):
```typescript
class RaftConsensus {
  // Raft leader election + log replication
  async electLeader(agents: string[]): Promise<string>
  async appendEntry(entry: unknown): Promise<boolean>
  async commit(): Promise<boolean>
}
```

### gossip.ts
Eventual consistency via gossip protocol:
```typescript
class GossipConsensus {
  // Agents gossip state to random peers until all converge
  async propagate(state: unknown, agents: string[]): Promise<void>
  async hasConverged(): Promise<boolean>
}
```

## Step 5 — Queen Coordinator (queen-coordinator.ts)

The queen agent that manages the swarm:

```typescript
class QueenCoordinator {
  constructor(
    private swarmId: string,
    private messageBus: MessageBus,
    private agentManager: AgentManager,
    private consensus: ConsensusAlgorithm
  )

  // Decompose a big task into subtasks for workers
  async decomposeTask(task: string): Promise<SubTask[]>

  // Assign subtasks to workers
  async assignSubTasks(subtasks: SubTask[]): Promise<void>

  // Wait for all workers to complete
  async waitForCompletion(timeout?: number): Promise<WorkerResult[]>

  // Merge worker results into final output
  async mergeResults(results: WorkerResult[]): Promise<FinalResult>

  // Handle worker failure
  async handleFailure(agentId: string, error: Error): Promise<void>
}
```

## Step 6 — Swarm Coordinator (swarm-coordinator.ts)

Main entry point:

```typescript
class SwarmCoordinator {
  private swarms: Map<string, SwarmState>

  async initialize(config: SwarmConfig): Promise<SwarmState>

  async spawnAgent(swarmId: string, type: AgentType): Promise<SwarmAgent>

  async terminateAgent(swarmId: string, agentId: string): Promise<void>

  async executeTask(swarmId: string, task: string): Promise<unknown>

  async scale(swarmId: string, targetAgents: number): Promise<void>

  getStatus(swarmId: string): SwarmState | undefined

  getMetrics(swarmId: string): SwarmMetrics

  async shutdown(swarmId: string): Promise<void>
}
```

## Wire into MCP Tools

Update `swarm-tools.ts`:

```typescript
// swarm/init handler
handler: async (input, ctx) => {
  const state = await swarmCoordinator.initialize({
    topology: input.topology,
    maxAgents: input.maxAgents,
    consensusAlgorithm: input.config?.consensusMechanism || 'majority',
    ...
  })
  return state
}
```

## Testing Phase 5

```typescript
// Init a swarm
const swarm = await swarmCoordinator.initialize({
  topology: 'hierarchical',
  maxAgents: 3,
  consensusAlgorithm: 'majority'
})
assert(swarm.status === 'active')

// Spawn agents
await swarmCoordinator.spawnAgent(swarm.swarmId, 'coder')
await swarmCoordinator.spawnAgent(swarm.swarmId, 'tester')
assert(swarm.agents.length === 2)

// Execute task (agents work in parallel)
const result = await swarmCoordinator.executeTask(
  swarm.swarmId,
  'build a login function with tests'
)
assert(result !== null)

// Scale up
await swarmCoordinator.scale(swarm.swarmId, 5)
assert(swarm.agents.length === 5)
```

## Acceptance Criteria

- [ ] All 5 topology types work
- [ ] Agents in swarm communicate via message bus
- [ ] Queen correctly decomposes and assigns tasks
- [ ] Workers execute in parallel (not sequential)
- [ ] Majority consensus works
- [ ] Raft consensus works
- [ ] Swarm scales up and down
- [ ] swarm/init MCP tool uses real SwarmCoordinator
- [ ] All tests pass

## Next Phase

Once Phase 5 is complete → [Phase 6: Memory System](phase-06-memory.md)
