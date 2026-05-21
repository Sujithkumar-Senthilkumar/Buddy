# 02 — Tech Stack

## Core Language & Runtime

| Technology | Version | Why |
|---|---|---|
| TypeScript | 5.x | Type safety, same as Ruflo, better DX |
| Node.js | 20+ LTS | Runtime for MCP server and agents |
| tsx | latest | Run TypeScript directly without compile step |

## MCP Server

| Technology | Why |
|---|---|
| Custom MCP Server (TypeScript) | Built from scratch, same pattern as Ruflo v3 |
| stdio transport | Default — works with VS Code MCP config |
| HTTP transport | For remote/network access |
| WebSocket transport | For real-time bidirectional communication |
| zod | Schema validation for all tool inputs |

## Memory System

| Technology | Why |
|---|---|
| LanceDB | Local vector DB, no server needed, best Node.js support, free, open source |
| better-sqlite3 | SQLite for structured queries, fast, local, no server |
| Hybrid Backend | Combines both — SQL for filtering, LanceDB for semantic search |

> Why LanceDB over ChromaDB?
> LanceDB is embedded (no separate server process), has better Node.js support,
> faster writes, and works fully offline. ChromaDB needs a Python server running.

## Embeddings

| Technology | Why |
|---|---|
| @xenova/transformers | Run embedding models locally in Node.js, free, no API key |
| all-MiniLM-L6-v2 | Default embedding model — small, fast, good quality |
| Persistent file cache | Avoid re-computing embeddings for same text |

## Intelligence / SONA

| Technology | Why |
|---|---|
| `agentdb` (npm) | Same package Ruflo uses — HNSW search, 9 RL algorithms, Thompson Sampling bandit, ReasoningBank, episodic Reflexion, hybrid BM25+dense retrieval. No need to build custom. |
| Custom trajectory tracker (TypeScript) | Thin wrapper: records steps, calls agentdb for pattern storage/retrieval |
| LanceDB | Long-term agent memory only — separate from SONA pattern learning |

> **Why agentdb instead of custom LanceDB HNSW?**
> `agentdb` (`npm show agentdb` → `3.0.0-alpha.14`) already ships HNSW search, RL algorithms,
> and ReasoningBank as a standalone package. Ruflo's `@claude-flow/neural` calls `agentdb`
> under the hood. Building the same from scratch with LanceDB would duplicate that work.
> LanceDB is kept for the memory system (Phase 6). agentdb is used for SONA learning (Phase 8).

## Swarm & Agents

| Technology | Why |
|---|---|
| Node.js child_process | Spawn agents as separate processes |
| Worker threads | For lightweight agents that don't need full process |
| EventEmitter | Message bus between agents |
| Custom consensus | Majority voting, Raft-inspired, Gossip protocol |

## Security

| Technology | Why |
|---|---|
| Custom input validator | Sanitize all tool inputs |
| Custom path validator | Prevent path traversal attacks |
| Custom PII detector | Detect and redact sensitive data |
| crypto (Node built-in) | Encryption, key generation, signing |

## Providers

| Technology | Why |
|---|---|
| openai (npm) | Copilot uses OpenAI-compatible API |
| ollama (npm) | Local LLM fallback, free, offline |
| Custom provider manager | Failover, routing, token optimization |

## VS Code Extension

| Technology | Why |
|---|---|
| VS Code Extension API | Official way to extend VS Code |
| @vscode/chat | Copilot Chat Participant API (@buddy) |
| vscode.lm | Language Model API for Copilot access |
| Webview API | Sidebar panel UI |
| React + Vite | Sidebar panel frontend |

## Plugin System

| Technology | Why |
|---|---|
| Custom plugin registry | Load/unload plugins at runtime |
| Node.js vm module | Sandboxed plugin execution |

## Federation

| Technology | Why |
|---|---|
| WebSocket (ws) | Agent-to-agent communication |
| crypto (ed25519) | Agent identity and message signing |
| Custom PII pipeline | Strip sensitive data before sending |

## Build & Dev Tools

| Technology | Why |
|---|---|
| pnpm | Fast package manager, workspace support |
| vitest | Fast testing framework |
| tsup | Bundle TypeScript packages |
| eslint | Code quality |

## Package Structure

```
d:\AI\Buddy\
├── package.json          ← root workspace
├── pnpm-workspace.yaml   ← workspace config
├── tsconfig.json         ← base TypeScript config
└── src\
    ├── mcp\package.json
    ├── tools\package.json
    ├── router\package.json
    ├── agents\package.json
    ├── swarm\package.json
    ├── memory\package.json
    ├── embeddings\package.json
    ├── intelligence\package.json
    ├── hooks\package.json
    ├── security\package.json
    ├── providers\package.json
    ├── plugins\package.json
    ├── federation\package.json
    └── extension\package.json
```

## Key Dependencies Summary

```json
{
  "dependencies": {
    "zod": "^3.x",
    "better-sqlite3": "^9.x",
    "@lancedb/lancedb": "^0.x",
    "@xenova/transformers": "^2.x",
    "openai": "^4.x",
    "ollama": "^0.x",
    "ws": "^8.x"
  },
  "devDependencies": {
    "typescript": "^5.x",
    "tsx": "^4.x",
    "vitest": "^1.x",
    "tsup": "^8.x"
  }
}
```
