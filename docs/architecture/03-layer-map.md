# 03 — Layer Map

Every layer in Buddy, what it contains, what it depends on, and what depends on it.

## Dependency Order (bottom to top)

```
Layer 14: VS Code Extension + Copilot   ← depends on ALL layers
Layer 13: Federation                     ← depends on security, memory, agents
Layer 12: Plugin System                  ← depends on shared types
Layer 11: Providers                      ← depends on security
Layer 10: Security + AIDefence           ← depends on nothing (standalone)
Layer 9:  Hooks + Workers                ← depends on memory, router, agents
Layer 8:  Intelligence / SONA            ← depends on memory, embeddings
Layer 7:  Embeddings                     ← depends on nothing (standalone)
Layer 6:  Memory System                  ← depends on embeddings
Layer 5:  Swarm Coordinator              ← depends on agents, memory
Layer 4:  Agent System                   ← depends on memory, providers, security
Layer 3:  Router + Task System           ← depends on agents, memory
Layer 2:  MCP Tools                      ← depends on all layers below
Layer 1:  MCP Server                     ← depends on nothing (foundation)
```

## Layer 1 — MCP Server

```
src/mcp/
├── server.ts           ← MCPServer class, start/stop
├── server-entry.ts     ← CLI entry point (npx buddy mcp start)
├── tool-registry.ts    ← register/execute tools
├── session-manager.ts  ← manage client sessions
├── connection-pool.ts  ← pool of connections
├── rate-limiter.ts     ← prevent abuse
├── transport/
│   ├── stdio.ts        ← stdin/stdout transport (default)
│   ├── http.ts         ← HTTP REST transport
│   └── websocket.ts    ← WebSocket transport
└── types.ts            ← shared types
```

Depends on: nothing
Used by: everything

---

## Layer 2 — MCP Tools

```
src/tools/
├── agent-tools.ts      ← agent/spawn, agent/list, agent/terminate, agent/status
├── swarm-tools.ts      ← swarm/init, swarm/status, swarm/scale
├── memory-tools.ts     ← memory/store, memory/search, memory/list
├── config-tools.ts     ← config/load, config/save, config/validate
├── hooks-tools.ts      ← hooks/pre-edit, hooks/post-edit, hooks/route, hooks/metrics
├── task-tools.ts       ← tasks/create, tasks/list, tasks/status, tasks/cancel
├── system-tools.ts     ← system/status, system/metrics, system/health
├── session-tools.ts    ← session/save, session/restore, session/list
├── worker-tools.ts     ← worker/dispatch, worker/status, worker/results
├── sona-tools.ts       ← sona/trajectory/*, sona/pattern/find, sona/stats
├── federation-tools.ts ← federation/status, federation/spawn, federation/broadcast
└── index.ts            ← getAllTools() export
```

Depends on: Layer 1 (MCP Server types)
Used by: any MCP client (Copilot, Claude, etc.)

---

## Layer 3 — Router + Task System

```
src/router/
├── router.ts           ← main router, routeTask()
├── pattern-matcher.ts  ← keyword/regex pattern matching
├── bandit.ts           ← multi-armed bandit for learning best agent
├── task-queue.ts       ← task queue management
├── task-tracker.ts     ← track task status
└── types.ts
```

Depends on: Layer 1 (MCP), Layer 4 (Agent types)
Used by: Layer 2 (MCP Tools), Layer 9 (Hooks)

---

## Layer 4 — Agent System

```
src/agents/
├── agent-manager.ts    ← spawn/terminate/list agents
├── agent-process.ts    ← child process wrapper
├── agent-pool.ts       ← pool of available agents
├── agent-lifecycle.ts  ← state machine: idle→busy→done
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

Depends on: Layer 6 (Memory), Layer 11 (Providers), Layer 10 (Security)
Used by: Layer 3 (Router), Layer 5 (Swarm)

---

## Layer 5 — Swarm Coordinator

```
src/swarm/
├── swarm-coordinator.ts    ← main coordinator
├── queen-coordinator.ts    ← queen agent assigns tasks
├── topology-manager.ts     ← hierarchical/mesh/adaptive/collective
├── message-bus.ts          ← agent-to-agent communication
├── agent-pool.ts           ← swarm-level agent pool
├── consensus/
│   ├── majority.ts         ← simple majority vote
│   ├── raft.ts             ← Raft consensus
│   └── gossip.ts           ← Gossip protocol
└── types.ts
```

Depends on: Layer 4 (Agents), Layer 6 (Memory)
Used by: Layer 2 (MCP Tools), Layer 3 (Router)

---

## Layer 6 — Memory System

```
src/memory/
├── hybrid-backend.ts       ← combines SQLite + LanceDB
├── sqlite-backend.ts       ← structured queries
├── lancedb-backend.ts      ← vector similarity search
├── hnsw-index.ts           ← HNSW indexing for fast search
├── memory-graph.ts         ← entity relationship graph
├── cache-manager.ts        ← in-memory cache layer
├── consolidator.ts         ← merge/deduplicate memories
└── types.ts
```

Depends on: Layer 7 (Embeddings)
Used by: Layer 4 (Agents), Layer 5 (Swarm), Layer 8 (Intelligence)

---

## Layer 7 — Embeddings

```
src/embeddings/
├── embedding-service.ts    ← main service, computeEmbedding()
├── transformers-loader.ts  ← load @xenova/transformers model
├── chunking.ts             ← split long text into chunks
├── normalization.ts        ← normalize vectors
├── persistent-cache.ts     ← cache embeddings to disk
└── types.ts
```

Depends on: nothing (standalone)
Used by: Layer 6 (Memory), Layer 8 (Intelligence)

---

## Layer 8 — Intelligence / SONA

```
src/intelligence/
├── sona-manager.ts         ← main SONA manager
├── trajectory-tracker.ts   ← record agent actions
├── pattern-learner.ts      ← learn from trajectories
├── moe-router.ts           ← Mixture of Experts model router
├── reasoning-bank.ts       ← store/retrieve reasoning chains
├── persistent-sona.ts      ← persist SONA state to disk
└── types.ts
```

Depends on: Layer 6 (Memory), Layer 7 (Embeddings)
Used by: Layer 4 (Agents), Layer 9 (Hooks)

---

## Layer 9 — Hooks + Workers

```
src/hooks/
├── hooks-daemon.ts         ← main daemon process
├── hook-registry.ts        ← register/fire hooks
├── hooks/
│   ├── pre-edit.ts         ← fires before file edit
│   ├── post-edit.ts        ← fires after file edit
│   ├── pre-command.ts      ← fires before command
│   └── post-command.ts     ← fires after command
├── workers/
│   ├── audit-worker.ts     ← auto security audit
│   ├── optimize-worker.ts  ← auto optimization suggestions
│   ├── testgap-worker.ts   ← find missing tests
│   ├── docs-worker.ts      ← auto doc generation
│   └── memory-worker.ts    ← auto memory consolidation
└── types.ts
```

Depends on: Layer 3 (Router), Layer 6 (Memory), Layer 8 (Intelligence)
Used by: Layer 14 (VS Code Extension)

---

## Layer 10 — Security + AIDefence

```
src/security/
├── input-validator.ts      ← sanitize all inputs
├── path-validator.ts       ← prevent path traversal
├── pii-detector.ts         ← detect/redact PII
├── prompt-injection.ts     ← detect prompt injection attacks
├── cve-remediation.ts      ← known CVE patterns
├── safe-executor.ts        ← safe command execution
├── encryption.ts           ← encrypt sensitive data
└── types.ts
```

Depends on: nothing (standalone)
Used by: Layer 4 (Agents), Layer 13 (Federation), Layer 14 (Extension)

---

## Layer 11 — Providers

```
src/providers/
├── provider-manager.ts     ← manage all providers, failover
├── openai-provider.ts      ← Copilot/OpenAI (primary)
├── ollama-provider.ts      ← Ollama local (fallback)
├── base-provider.ts        ← base class
├── multi-model-router.ts   ← route to best model per task
├── token-optimizer.ts      ← minimize token usage
└── types.ts
```

Depends on: Layer 10 (Security)
Used by: Layer 4 (Agents), Layer 8 (Intelligence)

---

## Layer 12 — Plugin System

```
src/plugins/
├── plugin-registry.ts      ← register/load/unload plugins
├── plugin-loader.ts        ← dynamic plugin loading
├── plugin-sdk.ts           ← SDK for plugin authors
├── plugin-security.ts      ← sandbox plugin execution
└── types.ts
```

Depends on: shared types
Used by: Layer 14 (Extension)

---

## Layer 13 — Federation

```
src/federation/
├── federation-hub.ts       ← main federation hub
├── identity.ts             ← ed25519 keypair, signing
├── trust-manager.ts        ← trust scoring per peer
├── pii-pipeline.ts         ← strip PII before sending
├── transport.ts            ← WebSocket transport
└── types.ts
```

Depends on: Layer 10 (Security), Layer 6 (Memory), Layer 4 (Agents)
Used by: Layer 14 (Extension)

---

## Layer 14 — VS Code Extension + Copilot

```
src/extension/
├── extension.ts            ← VS Code extension entry point
├── chat-participant.ts     ← @buddy Copilot Chat Participant
├── sidebar/
│   ├── panel.ts            ← sidebar panel provider
│   └── ui/                 ← React UI for sidebar
├── mcp-client.ts           ← connects extension to MCP server
├── event-hooks.ts          ← VS Code events → hooks system
└── types.ts
```

Depends on: ALL layers (via MCP client)
Used by: nothing (top layer)
