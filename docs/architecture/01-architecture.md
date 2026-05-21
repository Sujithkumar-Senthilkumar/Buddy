# 01 — Architecture

## System Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                        ENTRY LAYER                          │
│   VS Code Extension (@buddy chat) + Sidebar Panel           │
└─────────────────────────┬───────────────────────────────────┘
                          │
┌─────────────────────────▼───────────────────────────────────┐
│                     MCP SERVER                              │
│   Transport (stdio/http/ws) + Session Manager               │
│   Tool Registry + Connection Pool + Rate Limiter            │
└──────┬──────────┬──────────┬──────────┬─────────────────────┘
       │          │          │          │
┌──────▼──┐ ┌────▼────┐ ┌───▼───┐ ┌────▼────────────────────┐
│ ROUTER  │ │  HOOKS  │ │ TASKS │ │     MCP TOOLS (11)       │
│ Pattern │ │ Daemon  │ │ Queue │ │ agent/swarm/memory/config │
│ Bandit  │ │ Workers │ │       │ │ hooks/task/system/session │
└──────┬──┘ └────┬────┘ └───┬───┘ │ worker/sona/federation   │
       │         │          │     └─────────────────────────┘
┌──────▼─────────▼──────────▼──────────────────────────────┐
│                  SWARM COORDINATOR                         │
│  Queen Coordinator + Topology Manager + Message Bus        │
│  Consensus (Raft/Gossip/Byzantine) + Agent Pool            │
└──────────────────────────┬────────────────────────────────┘
                           │
┌──────────────────────────▼────────────────────────────────┐
│                    AGENT SYSTEM                            │
│  Spawnable Processes: coder, tester, reviewer, architect   │
│  security, devops, researcher, docs, frontend, backend     │
│  Agent Lifecycle + Agent Pool + Process Manager            │
└──────────────────────────┬────────────────────────────────┘
                           │
       ┌───────────────────┼───────────────────┐
       │                   │                   │
┌──────▼──────┐  ┌─────────▼──────┐  ┌────────▼────────┐
│  MEMORY     │  │  INTELLIGENCE  │  │   PROVIDERS     │
│  SQLite     │  │  SONA          │  │  Copilot/OpenAI │
│  LanceDB    │  │  Trajectories  │  │  Ollama         │
│  Hybrid     │  │  Patterns      │  │  Failover       │
│  HNSW       │  │  MoE Router    │  │  Token Opt.     │
└──────┬──────┘  │  ReasoningBank │  └─────────────────┘
       │         └────────────────┘
┌──────▼──────┐
│  EMBEDDINGS │
│  Service    │
│  Chunking   │
│  Cache      │
└─────────────┘
```

## Layer Descriptions

### Entry Layer
- VS Code Extension with `@buddy` Copilot Chat Participant
- Sidebar Panel for visual agent/swarm management
- Receives user input, passes to MCP Server

### MCP Server (Phase 1)
- The central nervous system — everything goes through here
- Supports 3 transports: stdio, HTTP, WebSocket
- Manages sessions, rate limiting, connection pooling
- Registers and executes all tools

### MCP Tools (Phase 2)
- 11 tool groups exposed via MCP protocol
- Any MCP-compatible client (Copilot, Claude, etc.) can call these
- Tools are the API surface of the entire framework

### Router (Phase 3)
- Reads task description, decides which agent handles it
- Uses pattern matching + multi-armed bandit algorithm
- Learns which agent performs best for which task type

### Hooks + Workers (Phase 9)
- Hooks daemon listens to VS Code events
- Pre/post edit, pre/post command, file save triggers
- 12 background workers run automatically (audit, optimize, testgaps, etc.)

### Swarm Coordinator (Phase 5)
- Manages groups of agents working together
- 5 topology types: hierarchical, mesh, adaptive, collective, hierarchical-mesh
- Queen coordinator assigns tasks, message bus handles communication
- Consensus algorithms ensure agents agree on results

### Agent System (Phase 4)
- Each agent is a spawnable Node.js child process
- Agents have types (coder, tester, etc.) with specific capabilities
- Agent pool manages lifecycle: spawn, assign, monitor, terminate

### Memory System (Phase 6)
- SQLite: structured queries, fast lookups by ID/type/agent
- LanceDB: vector similarity search (semantic memory)
- Hybrid backend: combines both — SQL filter + vector search
- HNSW indexing: 150x faster vector search

### Embeddings (Phase 7)
- Converts text to vector embeddings
- Feeds into LanceDB for semantic memory search
- Persistent cache to avoid re-computing embeddings

### Intelligence / SONA (Phase 8)
- Records every agent action as a trajectory
- Learns from success/failure patterns
- MoE (Mixture of Experts) router picks best model per task
- ReasoningBank stores reusable reasoning chains

### Security + AIDefence (Phase 10)
- Input validation, path traversal prevention
- CVE remediation patterns
- Prompt injection detection
- PII detection and redaction

### Providers (Phase 11)
- Copilot/OpenAI as primary LLM provider
- Ollama as local fallback (free, offline)
- Multi-model router with automatic failover
- Token usage optimizer

### Plugin System (Phase 12)
- Plugin registry and SDK
- Load/unload plugins at runtime
- Plugin security sandboxing

### Federation (Phase 13)
- Agents on different machines collaborate
- Zero-trust: mTLS + ed25519 identity
- PII stripped before data leaves your machine
- Trust scoring: agents earn trust over time

### VS Code Extension (Phase 14)
- `@buddy` Copilot Chat Participant
- Sidebar panel with agent/swarm dashboard
- Wires VS Code events to hooks system
- Connects Copilot to MCP server

## Data Flow Example

```
User types: "@buddy build login feature with tests and security review"
    │
    ▼
VS Code Extension receives message
    │
    ▼
MCP Server receives request
    │
    ▼
Router analyzes: "build" + "tests" + "security" → needs swarm
    │
    ▼
Swarm init: hierarchical topology, 3 agents
    │
    ├── Coder Agent spawned    → writes login code
    ├── Tester Agent spawned   → writes tests (parallel)
    └── Security Agent spawned → scans for vulns (parallel)
    │
    ▼
All agents share memory namespace "login-feature-session-001"
    │
    ▼
SONA records trajectory: what worked, what failed
    │
    ▼
Results merged by Queen Coordinator
    │
    ▼
Response returned to @buddy chat
    │
    ▼
Memory saved: "login feature pattern → use coder+tester+security swarm"
```
