# 04 — Build Flow

## How to Build Buddy from Scratch

This document is the master guide. Follow phases in order.
Each phase has its own detailed doc in `docs/phases/`.

## Prerequisites

```bash
# Required
node --version   # must be 20+
pnpm --version   # install: npm install -g pnpm
git --version

# Optional but recommended
ollama           # for local LLM fallback
                 # install from https://ollama.ai
```

## Initial Project Setup

```bash
# Create project
mkdir d:\AI\Buddy
cd d:\AI\Buddy

# Init workspace
pnpm init
pnpm add -D typescript tsx vitest tsup @types/node

# Create tsconfig
# (see docs/reference/tsconfig.md)

# Create pnpm workspace
# (see docs/reference/workspace.md)
```

## Phase Execution Order

Always build in this order. Each phase depends on the previous.

```
Phase 1  → MCP Server          (foundation — build this first)
Phase 2  → MCP Tools           (API surface — needs Phase 1)
Phase 3  → Router              (task routing — needs Phase 2)
Phase 4  → Agent System        (workers — needs Phase 3)
Phase 5  → Swarm               (coordination — needs Phase 4)
Phase 6  → Memory              (persistence — needs Phase 5)
Phase 7  → Embeddings          (vectors — needed by Phase 6)
           ↑ NOTE: build Phase 7 before Phase 6 in practice
Phase 8  → Intelligence/SONA   (learning — needs Phase 6+7)
Phase 9  → Hooks + Workers     (automation — needs Phase 3+6+8)
Phase 10 → Security            (can build anytime, standalone)
Phase 11 → Providers           (LLM access — needs Phase 10)
Phase 12 → Plugins             (extensibility — needs all core)
Phase 13 → Federation          (multi-machine — needs Phase 10+6+4)
Phase 14 → VS Code Extension   (UI — needs everything)
```

## Minimum Viable Build (Phases 1-6)

To get a working system that can:
- Accept commands via MCP
- Route tasks to agents
- Run agents in parallel (swarm)
- Remember across sessions

Build only Phases 1 through 6 in order.

```bash
# After Phase 1-6 you can run:
npx tsx src/mcp/server-entry.ts --transport http --port 3000

# And call it from any MCP client
```

## Full Build (All 14 Phases)

Complete framework with learning, security, federation, and VS Code integration.

## Testing Each Phase

Each phase has its own test suite:

```bash
# Test a specific phase
pnpm vitest run src/mcp
pnpm vitest run src/tools
pnpm vitest run src/router
# etc.

# Test everything
pnpm vitest run
```

## Running the MCP Server

```bash
# stdio mode (for VS Code MCP config)
npx tsx src/mcp/server-entry.ts

# HTTP mode (for testing with curl/Postman)
npx tsx src/mcp/server-entry.ts --transport http --port 3000

# WebSocket mode
npx tsx src/mcp/server-entry.ts --transport websocket --port 3001
```

## Connecting to VS Code Copilot

After Phase 14, add to VS Code settings.json:

```json
{
  "github.copilot.chat.experimental.mcpServers": {
    "buddy": {
      "command": "npx",
      "args": ["tsx", "d:/AI/Buddy/src/mcp/server-entry.ts"]
    }
  }
}
```

## Phase Completion Checklist

Before moving to next phase, verify:

- [ ] All files created as per phase doc
- [ ] All tests passing (`pnpm vitest run src/<phase>`)
- [ ] MCP server still starts without errors
- [ ] New tools appear in `tools/list` response
- [ ] No TypeScript errors (`pnpm tsc --noEmit`)

## Common Issues

| Issue | Fix |
|---|---|
| `Cannot find module` | Run `pnpm install` in the package directory |
| `Port already in use` | Change port with `--port 3001` |
| `LanceDB native error` | Run `pnpm rebuild` to rebuild native modules |
| `Embedding model download` | First run downloads model (~25MB), wait for it |
| `Agent process crash` | Check agent logs in `.buddy/logs/agents/` |
