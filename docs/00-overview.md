# 00 — Buddy Overview

## What is Buddy?

Buddy is a multi-agent AI orchestration framework for GitHub Copilot + VS Code.

It is inspired by Ruflo (formerly Claude-Flow) but built from scratch for the Copilot ecosystem instead of Claude Code.

## The Problem Buddy Solves

GitHub Copilot is a powerful single AI assistant. But when you have a large task like:

> "Build a full authentication system with tests, security review, docs and a PR"

Copilot does it alone, one step at a time, with no memory of past sessions, no parallel work, and no learning from mistakes.

Buddy solves this by giving Copilot a nervous system:

```
Without Buddy:
You → Copilot → Answer (alone, forgets everything, no parallelism)

With Buddy:
You → @buddy → SPARC Orchestrator → 5 phases, 5 agent types, shared memory
                  │
                  ├── Phase 1: Specification  (researcher)
                  ├── Phase 2: Pseudocode     (architect)
                  ├── Phase 3: Architecture   (architect)
                  ├── Phase 4: Refinement     (coder + tester + security ← parallel)
                  └── Phase 5: Completion     (reviewer)
                                  ↓
                              Memory (SQLite + LanceDB — shared across all agents)
                                  ↓
                              Learning (SONA — gets smarter each time)
```

## Core Capabilities

| Capability | Description |
|---|---|
| **SPARC Orchestration** | Plain text → automatic 5-phase pipeline (no /spawn needed) |
| Multi-Agent Swarm | Spawn 100+ specialized agents working in parallel |
| Persistent Memory | SQLite + LanceDB hybrid — remembers across sessions |
| Self-Learning | SONA trajectory tracking — learns from every task |
| Smart Router | Automatically routes tasks to the right agent |
| Hooks | Auto-triggers on VS Code events (save, edit, command) |
| Security | Input validation, PII detection, prompt injection defence |
| Providers | Copilot (primary) + Ollama (local fallback) with failover |
| Plugin System | Extend Buddy with custom plugins |
| Federation | Agents across machines collaborate securely |
| VS Code Extension | @buddy chat participant + sidebar panel |

## How It Compares to Ruflo

| Feature | Ruflo | Buddy |
|---|---|---|
| Target | Claude Code | GitHub Copilot + VS Code |
| Entry Point | npx ruflo / Claude plugins | VS Code Extension + @buddy |
| MCP Server | Yes | Yes (built from scratch) |
| Orchestration | SPARC via `sparc-orchestrator` agent | SPARC via `SparcOrchestrator` module |
| Agents | 100+ | 11 core (expandable) |
| Memory | AgentDB + SQLite | LanceDB + SQLite |
| Learning | SONA | SONA (same concept) |
| Providers | Claude, GPT, Gemini, Cohere, Ollama | Copilot/OpenAI + Ollama |
| Federation | Yes | Yes (Phase 13) |
| License | MIT | MIT |

## Who This Is For

- Developers using GitHub Copilot who want multi-agent orchestration
- Teams who want persistent AI memory across sessions
- Anyone who wants Copilot to learn from past work and get smarter

## Project Principles

1. **MCP First** — everything goes through the MCP server
2. **Modular** — each phase is independent and can be built/tested alone
3. **Local First** — works fully offline with Ollama, no cloud required
4. **Open** — MIT license, self-hostable, no vendor lock-in
5. **Incremental** — start with Phase 1, add phases as needed

## Folder Structure (Final)

```
d:\AI\Buddy\
├── src\
│   ├── mcp\              ← Phase 1: MCP Server
│   ├── tools\            ← Phase 2: MCP Tools
│   ├── router\           ← Phase 3: Router
│   ├── agents\           ← Phase 4: Agent System
│   ├── swarm\            ← Phase 5: Swarm Coordinator
│   ├── memory\           ← Phase 6: Memory System
│   ├── embeddings\       ← Phase 7: Embeddings
│   ├── intelligence\     ← Phase 8: SONA Intelligence
│   ├── hooks\            ← Phase 9: Hooks + Workers
│   ├── security\         ← Phase 10: Security
│   ├── providers\        ← Phase 11: Providers
│   ├── plugins\          ← Phase 12: Plugin System
│   ├── federation\       ← Phase 13: Federation
│   └── extension\        ← Phase 14: VS Code Extension
├── docs\
│   ├── phases\           ← Phase-by-phase build docs
│   ├── architecture\     ← System design docs
│   └── reference\        ← API and tool reference
├── tests\
├── package.json
└── tsconfig.json
```
