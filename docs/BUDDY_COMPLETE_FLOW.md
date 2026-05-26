# Buddy — Complete End-to-End Flow & Architecture Deep Dive

> Covers every question about how Buddy actually works under the hood:
> databases, parallelism, context sharing, which model runs when, result display,
> consensus, topology, the 63 MCP tools, and all edge cases.

---

## Table of Contents

1. [The 10,000-foot view](#1-the-10000-foot-view)
2. [What SQLite does and where](#2-what-sqlite-does-and-where)
3. [What LanceDB does and where](#3-what-lancedb-does-and-where)
4. [Why two databases? The hybrid strategy](#4-why-two-databases-the-hybrid-strategy)
5. [How multi-agent parallelism works (Copilot has ONE model)](#5-how-multi-agent-parallelism-works-copilot-has-one-model)
6. [How all agents stay in the same context (shared memory)](#6-how-all-agents-stay-in-the-same-context-shared-memory)
7. [Which model actually runs — Copilot, GPT-4o, Claude?](#7-which-model-actually-runs--copilot-gpt-4o-claude)
8. [How results are streamed back to the chat panel](#8-how-results-are-streamed-back-to-the-chat-panel)
9. [How outputs are verified — are they correct?](#9-how-outputs-are-verified--are-they-correct)
10. [Why topology? What does it change?](#10-why-topology-what-does-it-change)
11. [The 63 MCP tools — full reference](#11-the-63-mcp-tools--full-reference)
12. [Complete SPARC pipeline flow (the main happy path)](#12-complete-sparc-pipeline-flow-the-main-happy-path)
13. [Edge cases and what Buddy does about them](#13-edge-cases-and-what-buddy-does-about-them)
14. [Data flow diagram — every component connected](#14-data-flow-diagram--every-component-connected)

---

## 1. The 10,000-foot view

When you type `@buddy build a JWT auth REST API` in VS Code chat, this is what happens:

```
You (VS Code chat)
  │
  ▼
@buddy chat participant  ← Phase 14 (extension.ts / chat-participant.ts)
  │
  ▼
SPARC Orchestrator       ← Phase 8 (sparc-orchestrator.ts)
  │  runs 5 phases sequentially
  ▼
AgentManager             ← Phase 4 (agent-manager.ts)
  │  spawns Node.js child processes
  │
  ├── researcher child process  ──→ LLM (Copilot proxy)
  ├── architect child process   ──→ LLM (Copilot proxy)
  ├── coder child process       ──→ LLM (Copilot proxy)  ← Phase 4 parallel
  ├── tester child process      ──→ LLM (Copilot proxy)  ← Phase 4 parallel
  └── security child process    ──→ LLM (Copilot proxy)  ← Phase 4 parallel
          │
          ▼
    HybridBackend (shared)       ← Phase 6 (hybrid-backend.ts)
      ├── SQLite  (.buddy/memory/buddy.db)
      └── LanceDB (.buddy/memory/vectors/)
          │
          ▼
    SONA Manager                 ← Phase 8 (sona-manager.ts)
    (learns from each task)
          │
          ▼
    Result streamed back         ← Phase 14 (chat-participant.ts)
    to @buddy chat panel
```

---

## 2. What SQLite does and where

**File:** `src/memory/sqlite-backend.ts`
**Database file:** `.buddy/memory/buddy.db` (or VS Code global storage path)

### What it stores

SQLite is the **structured, queryable backbone** of Buddy's memory. Every memory entry goes into SQLite first, always.

```
memories table
┌─────────┬────────────┬──────┬──────────┬───────────┬────────────────┐
│ id      │ content    │ type │ agent_id │ namespace │ timestamp      │
│ mem-001 │ "Use JWT…" │ code │ coder    │ auth-feat │ 1748218800000  │
│ mem-002 │ "Test RS…" │ test │ tester   │ auth-feat │ 1748218900000  │
└─────────┴────────────┴──────┴──────────┴───────────┴────────────────┘
```

### What queries SQLite answers

| Question | SQL query |
|---|---|
| "Get memory with ID mem-001" | `SELECT * WHERE id = ?` — O(1) primary key |
| "All code memories from coder agent" | `SELECT * WHERE agent_id = 'coder' AND type = 'code'` |
| "All memories in namespace auth-feat" | `SELECT * WHERE namespace = 'auth-feat'` |
| "Memories from last 2 hours" | `SELECT * WHERE timestamp > ?` |
| "Search for 'JWT' in content" | FTS5 virtual table — full-text index |

### Where it is called in the code

```
src/tools/memory-tools.ts      → memory/store, memory/list
src/memory/hybrid-backend.ts   → store(), retrieve(), query(), textSearch()
src/memory/consolidator.ts     → deleteExpired(), deleteByNamespace()
src/memory/memory-graph.ts     → memory_edges table (causal links)
```

### Also stores: memory graph edges

```
memory_edges table
┌─────────┬─────────┬──────────┬────────────────┐
│ from_id │ to_id   │ relation │ created_at     │
│ mem-001 │ mem-002 │ caused   │ 1748218950000  │
└─────────┴─────────┴──────────┴────────────────┘
```
This lets you ask: "What did the JWT decision (mem-001) cause?" → mem-002.

---

## 3. What LanceDB does and where

**File:** `src/memory/lancedb-backend.ts`
**Storage folder:** `.buddy/memory/vectors/` (Apache Arrow format on disk)

### What it stores

LanceDB stores the **same memories but as 384-dimensional vectors** (embeddings).
When you store "Use JWT for stateless authentication", the EmbeddingService converts that text into a list of 384 numbers that represent its *meaning*.

```
LanceDB table (memories)
┌─────────┬────────────┬──────────────────────────────────────────────────┐
│ id      │ content    │ vector (384 floats)                              │
│ mem-001 │ "Use JWT…" │ [0.12, -0.43, 0.87, 0.01, …]  ← 384 numbers    │
│ mem-002 │ "OAuth2…"  │ [0.11, -0.41, 0.85, 0.02, …]  ← similar vector │
└─────────┴────────────┴──────────────────────────────────────────────────┘
```

### What queries LanceDB answers

| Question | How |
|---|---|
| "Find memories similar to 'token validation'" | Embed query → ANN vector search (IVF-PQ index) |
| "What is semantically related to 'authentication'?" | Returns OAuth2, JWT, sessions, etc. — even if those exact words aren't in the query |

### Why it is faster for semantic search

LanceDB uses an **IVF-PQ index** (similar to HNSW) once you have 1,000+ memories.
- 100 memories: ~0.01ms, 150× faster than brute force
- 10,000 memories: ~0.05ms, 2,500× faster
- 100,000 memories: ~0.1ms, 12,500× faster

### Where it is called

```
src/memory/lancedb-backend.ts   → store(), vectorSearch(), delete()
src/memory/hybrid-backend.ts    → hybridSearch() → lancedb.vectorSearch()
src/memory/hnsw-index.ts        → buildIndex(), compact() — manages the IVF-PQ index
src/embeddings/embedding-service.ts → generates the 384-dim vectors
```

---

## 4. Why two databases? The hybrid strategy

**One sentence:** SQLite for "find it exactly", LanceDB for "find something like it".

```
You ask: memory/search "how did we handle auth last time?"
                │
                ▼
        HybridBackend.hybridSearch()
                │
      ┌─────────┴──────────┐
      │                    │
      ▼                    ▼
  Embed query          (filter by
  → LanceDB ANN        namespace/type
    search             if specified)
      │                    │
      └─────────┬──────────┘
                │
        post-filter + re-rank
        by similarity score
                │
                ▼
        Top-K results returned
        (e.g. "We used JWT RS256 because…")
```

```
You ask: memory/list  (filter: namespace="auth-feat", type="code")
                │
                ▼
        SQLite query only
        (LanceDB not consulted — exact filter, no semantics needed)
```

**Edge case: What if LanceDB has no vectors yet?**
`hybridSearch()` catches the error and falls back to `sqlite.textSearch()` using FTS5. You still get results, just keyword-based instead of semantic.

**Edge case: What if the EmbeddingService fails?**
`hybrid-backend.ts` catches the embedding error and stores the memory in SQLite only (without a vector). It still works — just won't show up in semantic search.

---

## 5. How multi-agent parallelism works (Copilot has ONE model)

This is the most important question. Here is the real answer:

### The key insight: "parallel" means parallel Node.js processes, not parallel model connections

Copilot (or any LLM provider) is called via HTTP API. You can make **multiple concurrent HTTP requests** to the same model — exactly like how a web browser opens multiple tabs to the same website at once.

```
Extension Host (main process)
        │
        ├── fork() → coder agent process   → HTTP POST api.githubcopilot.com ──→ GPT-4o
        ├── fork() → tester agent process  → HTTP POST api.githubcopilot.com ──→ GPT-4o-mini
        └── fork() → security agent process→ HTTP POST api.githubcopilot.com ──→ GPT-4o
                │              │                    │
                └──────────────┴────────────────────┘
                              all 3 in-flight simultaneously
                              (Promise.all in queen-coordinator.ts)
```

### The code that does this

**`queen-coordinator.ts` lines ~90-130:**
```typescript
// Executes all tasks in topological order, running independent tasks in parallel
const taskGroups = this.resolveOrder(tasks);
const results = await Promise.all(
  taskGroups.map(task => this.agentManager.assignTask(agentId, task.description))
);
```

**`agent-process.ts`:** Each agent is a real OS process forked via `child_process.fork()`.
```
OS process table:
  PID 1234  node extension host     ← your VS Code window
  PID 1235  node agent-runner.ts    ← coder agent  (runs concurrently)
  PID 1236  node agent-runner.ts    ← tester agent (runs concurrently)
  PID 1237  node agent-runner.ts    ← security agent (runs concurrently)
```

**`agent-runner.ts` → `provider-manager.ts` → `openai-provider.ts`:**
Each child process independently calls the Copilot API and waits for its response.

### Why this works with "one model"

You are NOT limited to one call at a time. The Copilot API (like all HTTP APIs) handles concurrent requests. The model processes them potentially on different servers in parallel. Rate limits apply, but Buddy's `rate-limiter.ts` handles that.

### SPARC Phase 4 is the parallel phase

```
Phase 1: researcher   → runs alone    → LLM call 1
Phase 2: architect    → runs alone    → LLM call 2
Phase 3: architect    → runs alone    → LLM call 3
Phase 4: coder        ─┐
         tester        ├─ all 3 run simultaneously → 3 LLM calls at once
         security      ─┘
Phase 5: reviewer     → runs alone    → LLM call 7
```

---

## 6. How all agents stay in the same context (shared memory)

### The singleton HybridBackend

`extension.ts` initializes ONE `HybridBackend` instance and all agents share it:

```typescript
// extension.ts
const dbPath = path.join(context.globalStorageUri.fsPath, 'buddy.db');
getHybridBackend({ dbPath });  // creates the singleton
```

Every agent — whether running as a child process or in-process — reads from and writes to **the same SQLite file and LanceDB folder**.

### How agents share context during a SPARC run

The namespace is the shared "room":

```
SPARC run namespace: "sparc-1748218800-abc123"

Phase 1 (researcher) writes:
  memory/store { content: "Requirements: RS256 JWT, refresh tokens, 15min expiry",
                 namespace: "sparc-1748218800-abc123", type: "decision" }

Phase 2 (architect) reads:
  memory/search { query: "requirements auth", namespace: "sparc-1748218800-abc123" }
  → gets Phase 1's output and builds on it

Phase 3 (architect) reads both Phase 1 + 2 artifacts, writes architecture.

Phase 4 (coder) reads:
  → "build JWT with RS256, 15min expiry, this architecture"
  
Phase 4 (tester) reads the same data:
  → "write tests for this JWT implementation with RS256"
  
Phase 4 (security) reads:
  → "audit this JWT setup for OWASP vulnerabilities"
```

### What the SONA context injection does (extra context boost)

Before each agent executes a task, `agent-runner.ts` calls:
```typescript
const sonaContext = await getSonaManager().getContext(payload.description);
```
This retrieves **patterns from past similar tasks** — not just the current run.
Example: "Last time we built a JWT API we used bcrypt for passwords, here's that pattern."
This is injected into the LLM system prompt as additional context.

### Edge case: child process vs in-process

Because `InProcessMCPClient` runs all tools directly in the extension host, **all agents share the same in-memory `HybridBackend` singleton** — no network calls, no race conditions.
Child processes (via `AgentProcess.fork()`) access the same SQLite file from disk — SQLite's WAL mode handles concurrent reads/writes safely.

---

## 7. Which model actually runs — Copilot, GPT-4o, Claude?

### The layered answer

```
You type in @buddy chat
        │
        ▼
1. The @buddy chat PARTICIPANT     ← uses the Copilot model YOU selected in VS Code
                                      (e.g. Claude Sonnet 4.6 or GPT-4o)
                                      This model is for the chat UI only.
        │
        ▼ (SPARC kicks off)
        │
2. Agent LLM calls                 ← uses the model selected by MultiModelRouter
   (coder, tester, etc.)             based on task type:

   TaskType   →   Model
   ─────────────────────────────────────
   code        →  gpt-4o           (strongest reasoning for code generation)
   test        →  gpt-4o-mini      (fast + cheap for test writing)
   review      →  gpt-4o           (deep reasoning for code review)
   docs        →  gpt-4o-mini      (fast for documentation)
   research    →  gpt-4o           (broad knowledge + reasoning)
   security    →  gpt-4o           (best for security analysis)
   general     →  gpt-4o-mini      (default fast model)
```

### The Copilot proxy

The `OpenAIProvider` points at `https://api.githubcopilot.com`. This is GitHub's proxy that wraps **every model in your Copilot subscription** in OpenAI-compatible format.

```typescript
// openai-provider.ts
const raw = await this.client.chat.completions.create({
  model: 'gpt-4o',           // ← MultiModelRouter picked this
  messages,                  // ← system prompt + SONA context + task
  max_tokens: 4096,
});
```

The same `OpenAIProvider` class handles GPT-4o, GPT-4o-mini, Claude Sonnet (via Copilot). You don't need a separate `AnthropicProvider`.

### Is the chat model (your selected model) used at all?

**Yes — for the streaming response in the chat panel.**
When `@buddy` responds in the chat, VS Code's Copilot Chat UI uses your currently selected model to render followups and process chat context. But the actual agent LLM calls go directly to the Copilot API from the agent child processes — not through the chat model.

### Failover chain

```
Primary: Copilot (OpenAI provider, priority 1)
    │ if fails (rate limit, network error, timeout)
    ▼
Fallback: Ollama (local, priority 2)
    │ if fails (Ollama not running)
    ▼
Error returned to SPARC → gate-fail event → displayed in chat
```

---

## 8. How results are streamed back to the chat panel

### The event-driven stream

`sparc-orchestrator.ts` is an **async generator** that yields events:

```typescript
for await (const event of sparc.run(task, namespace)) {
  switch (event.type) {
    case 'phase-start':    stream.progress("Phase 1 — Specification: researcher...");
    case 'phase-result':   stream.markdown(event.artifact);  // the actual output
    case 'gate-pass':      stream.markdown("> ✅ Gate 1 passed");
    case 'gate-fail':      stream.markdown("> ⚠️ Gate issue — ...");
    case 'complete':       stream.markdown("---\n All phases done");
    case 'error':          stream.markdown("**Error in Phase X:** ...");
  }
}
```

### What shows in the chat (example output)

```
## Buddy — SPARC Orchestration
Task: build a JWT auth REST API
Pipeline: Specification → Pseudocode → Architecture → Refinement → Completion

### Phase 1 — Specification
_Agents: researcher_
Requirements: JWT RS256, refresh tokens, 15-minute expiry, 
user model with email+password, OWASP Top 10 compliance...

> ✅ Gate 1 passed — Specification

### Phase 2 — Pseudocode
_Agents: architect_
FUNCTION authenticate(email, password):
  user = DB.findByEmail(email)
  IF bcrypt.verify(password, user.hash)...

> ✅ Gate 2 passed — Pseudocode

### Phase 4 — Refinement
_Agents: coder, tester, security_

[coder result]
```typescript
export const generateToken = (userId: string) => { ... }
```

[tester result]
```typescript
describe('JWT', () => { it('should issue token', ...) })
```

[security result]
> OWASP Check: No secret in code, RS256 not HS256 ✓, expiry set ✓
```

### Phase 4 parallel — how outputs from 3 agents are combined

```typescript
// sparc-orchestrator.ts Phase 4
const phaseAgents = ['coder', 'tester', 'security'];
const results = await Promise.all(
  phaseAgents.map(type => agentManager.assignTask(agentId, task, { namespace }))
);
// All 3 results are joined and stored as one artifact
const combined = results.map(r => `[${r.type}]\n${r.result}`).join('\n\n');
```

Each agent's output is labeled and combined. The reviewer in Phase 5 sees all three outputs and validates the whole thing.

---

## 9. How outputs are verified — are they correct?

Buddy uses a **multi-layer verification system**:

### Layer 1: Gate checks (Phase 8 — sparc-orchestrator.ts)

After each SPARC phase, a word-count gate runs:

```
Phase 1 (spec)     → must be ≥ 30 words (ensures real requirements were generated)
Phase 2 (pseudo)   → must be ≥ 20 words
Phase 3 (arch)     → must be ≥ 20 words
Phase 4 (code)     → at least one agent must produce ≥ 20 words
Phase 5 (review)   → must be ≥ 10 words
```

If a gate fails, a `gate-fail` event is emitted in the stream and SPARC continues anyway (soft failure) rather than crashing.

### Layer 2: Consensus (Phase 5 — Swarm)

When multiple agents produce results on the same task (Phase 4), the Swarm's `MajorityConsensus` can be used to vote:
- If 2 out of 3 agents produce similar outputs → consensus reached → result accepted
- If results diverge significantly → logged as divergence, reviewer sees all versions

### Layer 3: Reviewer agent (Phase 5 of SPARC)

The `reviewer` agent in Phase 5 reads all prior artifacts from the shared namespace and produces a final validation:
- Does the code match the architecture?
- Do the tests cover the spec?
- Did security find issues?

### Layer 4: SONA trajectory scoring (Phase 8)

After each task completes, SONA records a **reward score**:
```
task completed successfully → reward: +0.8
task errored                → reward: -0.5
SONA context was helpful    → reward: +0.1
```
Over time, SONA learns which patterns led to successful vs failed tasks.

### What Buddy does NOT do

Buddy does not run the generated code and check if tests pass — that would require a sandboxed execution environment. The reviewer agent performs a semantic review, not a runtime check.

---

## 10. Why topology? What does it change?

Topology defines **how agents communicate with each other** within a swarm. It affects which agents can send messages to which other agents.

### Available topologies

```
hierarchical
─────────────
         [Queen]
        /   |   \
  [Coder] [Tester] [Security]
  
Queen assigns tasks. Workers only talk to queen.
Use case: controlled, predictable task delegation.

mesh
─────────────
  [Coder] ─── [Tester]
     │    ╲  ╱   │
     │     ╲╱    │
  [Security]─[Reviewer]
  
Every agent talks to every other agent.
Use case: collaborative tasks where agents need to share partial results.

hierarchical-mesh (default)
──────────────────────────────
         [Queen]
        /   |   \
  [Coder]─[Tester]─[Security]
      ↕       ↕       ↕
  (workers form a mesh among themselves)

Queen delegates + workers collaborate.
Use case: most real tasks — queen orchestrates, agents help each other.

collective
─────────────
Same as mesh but no designated queen.
All agents are equal peers.
Use case: brainstorming / ideation tasks.

adaptive
─────────────
Starts as hierarchical-mesh, SONA (Phase 8) can rebalance topology
based on observed communication patterns.
```

### What topology actually affects in code

`message-bus.ts` uses the topology graph from `TopologyManager` to decide whether a message from agent A to agent B is allowed:

```typescript
// message-bus.ts
send(fromId, toId, message) {
  const graph = topologyManager.getGraph();
  const connections = graph.edges.get(fromId) ?? [];
  if (!connections.includes(toId)) {
    // Message blocked — not connected in this topology
    return;
  }
  // Deliver message
}
```

For SPARC (the default flow), topology matters less because the SPARC orchestrator assigns work directly. Topology becomes critical when you do a **swarm run** (`@buddy /swarm`) where agents autonomously coordinate.

---

## 11. The 63 MCP tools — full reference

All tools live in `src/tools/`. They are called either by the chat participant or automatically by VS Code event hooks.

### Group 1: agent/* (4 tools)
| Tool | What it does |
|---|---|
| `agent/spawn` | Forks a new child process for an agent type (coder, tester, etc.) |
| `agent/list` | Returns all active agent states + token counts |
| `agent/status` | Returns status of a specific agent (idle/busy/done/error) |
| `agent/terminate` | Sends terminate message to agent, kills child process |

### Group 2: swarm/* (3 tools)
| Tool | What it does |
|---|---|
| `swarm/init` | Creates a new swarm with topology config, spawns queen + workers |
| `swarm/status` | Returns all swarms, agent counts, task counts |
| `swarm/scale` | Adds/removes agents from a running swarm (set target count) |

### Group 3: memory/* (4 tools)
| Tool | What it does |
|---|---|
| `memory/store` | Embeds content → writes to SQLite + LanceDB |
| `memory/search` | Embeds query → hybrid search (LanceDB ANN + SQLite filter) |
| `memory/list` | SQL filter query on SQLite (by namespace/type/agent) |
| `memory/delete` | Deletes from both SQLite and LanceDB |

### Group 4: config/* (3 tools)
| Tool | What it does |
|---|---|
| `config/load` | Reads `.buddy/config.json` |
| `config/save` | Writes config with validation |
| `config/validate` | Validates a config object without saving |

### Group 5: hooks/* (8 tools)
| Tool | What it does |
|---|---|
| `hooks/pre-edit` | Called before a file is saved — returns suggestions, runs pattern check |
| `hooks/post-edit` | Called after a file is saved — triggers workers (audit, lint, test-gap) |
| `hooks/pre-command` | Called before a terminal command — risk assessment |
| `hooks/post-command` | Called after terminal command — records outcome for SONA |
| `hooks/route` | Routes a task description to the best agent type |
| `hooks/explain` | Explains why a task was routed to a given agent |
| `hooks/metrics` | Returns SONA learning metrics (patterns learned, success rate) |
| `hooks/list` | Lists all registered hooks and their configurations |

### Group 6: tasks/* (8 tools)
| Tool | What it does |
|---|---|
| `tasks/create` | Creates a tracked task with dependencies |
| `tasks/list` | Lists tasks by status/agent |
| `tasks/status` | Gets status of a specific task |
| `tasks/cancel` | Cancels a pending or running task |
| `tasks/assign` | Assigns a task to a specific agent |
| `tasks/update` | Updates task metadata or status |
| `tasks/dependencies` | Resolves dependency graph for a task |
| `tasks/results` | Returns completed task results |

### Group 7: system/* (1 tool + 3 builtins)
| Tool | What it does |
|---|---|
| `system/status` | Full system status (agents, swarms, memory, hooks, workers) |
| `system/info` | Server name, version, transport (builtin) |
| `system/health` | Uptime, session count, tool count (builtin) |
| `system/metrics` | Request stats, latency percentiles (builtin) |

### Group 8: session/* (3 tools)
| Tool | What it does |
|---|---|
| `session/save` | Snapshots current agents + memory + tasks to JSON |
| `session/restore` | Restores a previous session snapshot |
| `session/list` | Lists all saved sessions |

### Group 9: worker/* (7 tools)
| Tool | What it does |
|---|---|
| `worker/dispatch` | Manually triggers a background worker |
| `worker/status` | Gets status of a running worker |
| `worker/cancel` | Cancels a running worker |
| `worker/triggers` | Lists all 12 available worker triggers |
| `worker/detect-triggers` | Scans a prompt/message for auto-trigger keywords |
| `worker/results` | Returns completed worker outputs |
| `worker/stats` | Aggregate stats across all workers |

#### The 12 workers (auto-triggered or manual)
| Worker | Triggered by | What it does |
|---|---|---|
| audit | post-edit (security files) | Runs security audit on changed file |
| test-gap | post-edit (source files) | Detects untested functions |
| lint | post-edit (.ts/.js) | Runs ESLint check |
| type-check | post-edit (.ts) | Runs tsc --noEmit |
| doc-gen | post-edit (source) | Generates/updates JSDoc |
| sona-learn | task-complete | Triggers SONA learning cycle |
| memory-consolidate | session-end | Deduplicates + prunes memories |
| coverage | manual | Runs test coverage analysis |
| dead-code | every 24h | Scans for unused exports |
| dependency | every 24h | Checks for outdated/vulnerable deps |
| optimize | every 7 days | Analyzes code for performance patterns |
| perf-profile | manual | Profiles hot code paths |

### Group 10: sona/* (10 tools)
| Tool | What it does |
|---|---|
| `sona/trajectory/begin` | Starts recording an agent's action trajectory |
| `sona/trajectory/step` | Records one step (action + reward) |
| `sona/trajectory/context` | Adds metadata context to a trajectory |
| `sona/trajectory/end` | Closes trajectory, triggers learning |
| `sona/trajectory/list` | Lists trajectories by verdict (success/failure) |
| `sona/pattern/find` | Finds similar patterns via HNSW vector search |
| `sona/lora/apply-micro` | Applies a micro-LoRA adaptation (~0.05ms) |
| `sona/force-learn` | Forces an immediate SONA learning cycle |
| `sona/stats` | Returns SONA stats (learn cycles, patterns, adaptations) |
| `sona/enabled` | Enable or disable SONA learning globally |

### Group 11: federation/* (8 tools)
| Tool | What it does |
|---|---|
| `federation/status` | Returns connection status of all federated peers |
| `federation/spawn-ephemeral` | Spawns a temporary agent on a remote node |
| `federation/terminate-ephemeral` | Terminates a remote ephemeral agent |
| `federation/list-ephemeral` | Lists all active ephemeral remote agents |
| `federation/register-swarm` | Registers a swarm with the federation hub |
| `federation/broadcast` | Sends a message to all connected federation peers |
| `federation/propose` | Proposes a cross-node consensus vote |
| `federation/vote` | Casts a vote in a cross-node consensus proposal |

**Total: 63 registered tools + 3 server builtins = 66 tools** (which is what the dashboard shows).

---

## 12. Complete SPARC pipeline flow (the main happy path)

```
User: "@buddy build a JWT authentication REST API"
                │
                ▼
extension.ts activate() (ran at VS Code startup)
  ├── InProcessMCPClient.start()         → loads all 63 tools into memory
  ├── registerChatParticipant()          → wires @buddy
  └── registerEventHooks()               → wires file-save/command triggers
                │
                ▼
chat-participant.ts handleTask("build a JWT...")
  │
  └─→ runSparc("build a JWT...", "sparc-1748218800-abc123")
                │
                ▼
sparc-orchestrator.ts SparcOrchestrator.run(task, namespace)

══════════════════════════════════
PHASE 1: Specification
══════════════════════════════════
1. yield event { type: 'phase-start', phase: 1, phaseName: 'Specification', agents: ['researcher'] }
   → chat shows: "Phase 1 — Specification: researcher..."

2. agentManager.spawn('researcher', task)
   └─→ AgentPool.acquire() → AgentProcess.start()
         └─→ child_process.fork('agent-runner.ts', ['agent-abc1', 'researcher', 'sparc-...'])
                  │
                  ▼
         agent-runner.ts in child process:
           1. sona.beginTrajectory('agent-abc1', 'researcher', { taskId, description })
           2. sonaContext = sona.getContext("build a JWT...")   // past JWT patterns
           3. provider = createProvider('copilot')             // OpenAIProvider
           4. taskType = AGENT_TASK_TYPE_MAP['researcher']     // → 'research'
           5. model = multiModelRouter.selectModel('research') // → 'gpt-4o'
           6. optimizer.computeContextBudget(...)             // fit in 4096 tokens
           7. response = await provider.complete({
                system: "You are a researcher agent. Analyse requirements...",
                context: sonaContext,    // past JWT memories
                task: "build a JWT auth REST API",
                taskType: 'research',
                maxTokens: 4096
              })
              // HTTP POST https://api.githubcopilot.com/chat/completions
              // model: gpt-4o, Authorization: Bearer <GITHUB_TOKEN>
           8. sona.recordStep(trajectoryId, 'task completed', { reward: 0.8 })
           9. sona.endTrajectory(trajectoryId, 'success')
          10. process.send({ type: 'result', payload: { result: "Requirements: RS256 JWT..." } })
                  │
                  ▼ (IPC back to parent)
         AgentProcess.sendTask() resolves with result
                  │
3. artifact = result.result
   hybridBackend.store({
     id: 'mem-...', content: artifact, type: 'decision',
     namespace: 'sparc-1748218800-abc123', agentId: 'agent-abc1',
     tier: 'episodic', timestamp: now
   })
   // → SQLite write + LanceDB write (auto-embedded)

4. gateCheck(1, artifact) → word count ≥ 30?
   → YES: yield event { type: 'gate-pass', phase: 1 }
   → NO:  yield event { type: 'gate-fail', phase: 1, message: "Artifact too short" }

5. yield event { type: 'phase-result', phase: 1, artifact: artifact }
   → chat shows the spec text

══════════════════════════════════
PHASE 2: Pseudocode  (architect)
PHASE 3: Architecture (architect)
══════════════════════════════════
Same as Phase 1 but:
  - Each reads Phase 1 artifact from memory via hybridBackend.hybridSearch()
  - Architect sees: "Requirements say RS256 JWT, now design the pseudocode"
  - Architect sees: "Here's the pseudocode, now design the module architecture"

══════════════════════════════════
PHASE 4: Refinement  (PARALLEL)
══════════════════════════════════
1. Three agents spawned, tasks created:
   - coder:    "Implement this JWT API (architecture + spec: <Phase 3 artifact>)"
   - tester:   "Write tests for this JWT API (spec: <Phase 1 artifact>)"
   - security: "Security audit this JWT design (spec: <Phase 1 artifact>)"

2. All three execute concurrently:
   Promise.all([
     agentManager.assignTask(coderId,    coderTask),    // HTTP to GPT-4o
     agentManager.assignTask(testerId,   testerTask),   // HTTP to GPT-4o-mini
     agentManager.assignTask(securityId, securityTask), // HTTP to GPT-4o
   ])
   
   OS: 3 child processes making 3 concurrent HTTP calls
   Response times vary — each awaits independently

3. All 3 results stored in namespace 'sparc-1748218800-abc123'

4. Combined artifact = "[coder]\n{code}\n\n[tester]\n{tests}\n\n[security]\n{audit}"

5. Gate check on combined artifact

══════════════════════════════════
PHASE 5: Completion  (reviewer)
══════════════════════════════════
1. Reviewer spawns, reads ALL memories from namespace via:
   hybridBackend.query({ namespace: 'sparc-1748218800-abc123', limit: 50 })
   
2. System prompt: "Review all 5 phases. Does code match spec? Tests cover requirements?
                   Security issues resolved?"

3. Returns final validation + summary

══════════════════════════════════
POST-SPARC
══════════════════════════════════
1. yield event { type: 'complete', message: "All 5 phases complete. ..." }

2. Hooks auto-trigger if user saves any generated files:
   VS Code onDidSaveTextDocument
     → hooks/post-edit
     → hooks-daemon: is it .ts? → lint worker, type-check worker, test-gap worker
     
3. SONA workers:
   - sona-learn worker records the whole SPARC trajectory
   - Next time someone asks for JWT auth, SONA context will include today's patterns
```

---

## 13. Edge cases and what Buddy does about them

| Edge Case | What Happens |
|---|---|
| **LLM call times out (30s)** | `BaseProvider` circuit breaker opens, `ProviderManager` tries Ollama fallback |
| **Ollama not running** | Error propagated to SPARC → `gate-fail` event → shown in chat |
| **Agent child process crashes** | `AgentProcess` emits `error`, `AgentManager` marks agent `error`, SPARC catches and yields `error` event |
| **LanceDB empty (no vectors yet)** | `hybridSearch` falls back to `sqlite.textSearch()` |
| **Embedding model fails to load** | Memory stored without vector; semantic search disabled, FTS still works |
| **SQLite ABI mismatch** | `sqlite-backend.ts` throws clear error: "run pnpm build:extension" |
| **Gate check fails** | `gate-fail` event emitted, SPARC continues to next phase (soft fail) |
| **User cancels mid-SPARC** | `token.isCancellationRequested` check at each event loop, stream ends cleanly |
| **Same memory stored twice** | `Consolidator.consolidate()` (nightly) finds cosine > 0.92, deletes older |
| **Swarm agent goes offline** | `SwarmCoordinator` reconciles orphaned swarms on next load (PID check) |
| **Federation peer unreachable** | `FederationBreakerService` circuit-breaker opens, peer marked `disconnected` |
| **Prompt injection in task** | `PromptInjectionDetector` in Phase 10 blocks task before it reaches LLM |
| **PII in memory content** | `PIIDetector.redact()` replaces emails/phones/SSNs before storage |
| **Rate limit hit** | `RateLimiter` queues requests, `circuit-breaker` in provider handles 429 retries |
| **Worker throws error** | `hooks-daemon.dispatchWorker()` is fire-and-forget, error never propagates to user |
| **Memory DB grows too large** | `Consolidator.prune(30)` deletes memories not accessed in 30 days with 0 access count |
| **@buddy /sparc with empty prompt** | Returns usage message with examples, no LLM calls made |
| **Unknown agent type spawned** | `agent-runner.ts` validates against VALID_TYPES, exits with readable error |

---

## 14. Data flow diagram — every component connected

```
┌─────────────────────────────────────────────────────────────────────┐
│                      VS CODE EXTENSION HOST                         │
│                                                                     │
│  ┌──────────────┐    ┌──────────────────┐    ┌───────────────────┐  │
│  │ @buddy Chat  │    │  Event Hooks     │    │ Sidebar Panel     │  │
│  │ Participant  │    │  (file saves,    │    │ (React webview)   │  │
│  │              │    │   commands)      │    │                   │  │
│  └──────┬───────┘    └────────┬─────────┘    └────────┬──────────┘  │
│         │                    │                        │             │
│         └────────────────────┼────────────────────────┘             │
│                              │                                      │
│                              ▼                                      │
│              ┌───────────────────────────────┐                      │
│              │   InProcessMCPClient          │                      │
│              │   (63 tools, no child process)│                      │
│              └──────────────┬────────────────┘                      │
│                             │ tool calls                            │
│         ┌───────────────────┼───────────────────────────┐          │
│         │                   │                           │           │
│    ┌────▼────┐         ┌────▼────┐               ┌──────▼──────┐   │
│    │ Router  │         │ Hooks   │               │    SONA     │   │
│    │ (Phase 3│         │ Daemon  │               │  Manager    │   │
│    │ Bandit) │         │+Workers │               │ (Phase 8)   │   │
│    └────┬────┘         └────┬────┘               └──────┬──────┘   │
│         │                   │                           │           │
│         ▼                   ▼                           ▼           │
│    ┌────────────────────────────────────────────────────────────┐   │
│    │                  AgentManager (Phase 4)                    │   │
│    │                  AgentPool + AgentLifecycle                │   │
│    └──────────────────────────┬─────────────────────────────────┘   │
│                               │ fork()                              │
└───────────────────────────────┼─────────────────────────────────────┘
                                │
         ┌──────────────────────┼──────────────────────┐
         │                      │                      │
         ▼                      ▼                      ▼
┌─────────────────┐  ┌─────────────────┐  ┌─────────────────┐
│  coder process  │  │  tester process │  │security process │
│  agent-runner.ts│  │  agent-runner.ts│  │ agent-runner.ts │
│                 │  │                 │  │                 │
│  ProviderManager│  │  ProviderManager│  │ ProviderManager │
│  ↓              │  │  ↓              │  │ ↓               │
│  OpenAIProvider │  │  OpenAIProvider │  │ OpenAIProvider  │
└────────┬────────┘  └────────┬────────┘  └────────┬────────┘
         │                    │                     │
         └────────────────────┼─────────────────────┘
                              │ 3 concurrent HTTP calls
                              ▼
              ┌───────────────────────────────┐
              │   GitHub Copilot Proxy API    │
              │  api.githubcopilot.com        │
              │                               │
              │  model: gpt-4o (code/review)  │
              │  model: gpt-4o-mini (tests)   │
              │  model: claude-* (if set)     │
              └───────────────────────────────┘

SHARED MEMORY (accessible from all processes):
┌──────────────────────────────────────────────────────────────┐
│                    HybridBackend                             │
│                                                              │
│  ┌─────────────────────────────┐  ┌────────────────────────┐│
│  │ SQLiteBackend               │  │ LanceDBBackend         ││
│  │ .buddy/memory/buddy.db      │  │ .buddy/memory/vectors/ ││
│  │                             │  │                        ││
│  │ • all memories (structured) │  │ • same memories as     ││
│  │ • FTS5 full-text search     │  │   384-dim vectors      ││
│  │ • memory graph edges        │  │ • ANN semantic search  ││
│  │ • exact/filter queries      │  │ • IVF-PQ index at 1k+  ││
│  └─────────────────────────────┘  └────────────────────────┘│
│                                                              │
│  EmbeddingService (@xenova/transformers, MiniLM-L6-v2, 384d)│
│  CacheManager (LRU, 500 entries, 60s TTL)                   │
│  HnswIndex (builds IVF-PQ index at 1000+ rows)              │
└──────────────────────────────────────────────────────────────┘

FEDERATION (Phase 13):
┌──────────────────────────────────────────────────────────────┐
│  FederationHub                                               │
│  ├── ed25519 keypair (.buddy/federation/node-key.json)       │
│  ├── DiscoveryService (find other Buddy instances)           │
│  ├── HandshakeService (mutual auth + TLS)                    │
│  ├── RoutingService (send tasks to remote agents)            │
│  ├── AuditService (log all cross-node operations)            │
│  └── PIIPipelineService (scrub PII before cross-node send)   │
│                    │ WebSocket                                │
│                    ▼                                         │
│          Other Buddy instances (other machines)              │
└──────────────────────────────────────────────────────────────┘
```

---

## Quick Reference: "What runs where?"

| Component | Process | Storage | Triggered by |
|---|---|---|---|
| @buddy chat participant | Extension host | — | User typing |
| InProcessMCPClient | Extension host | — | Extension activate |
| agent/spawn → coder | Child process (fork) | — | SPARC / user |
| SQLite writes | Extension host or child | buddy.db file | memory/store |
| LanceDB writes | Extension host or child | vectors/ folder | memory/store |
| Embedding model | Extension host (first load) | .buddy/embeddings/ cache | memory/store |
| SONA trajectory | Extension host | .buddy/intelligence/ | Every agent task |
| Hooks workers (lint, etc.) | Extension host (async) | — | File save |
| Consolidator | Extension host (scheduled) | buddy.db | Every 24h / session end |
| Federation peers | Extension host (WS) | .buddy/federation/ | swarm/federation tools |
