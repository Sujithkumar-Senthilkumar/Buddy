# MCP Tools Reference

Complete reference for all 11 MCP tool groups in Buddy.

## Tool Groups

| Group | Tools | Phase |
|---|---|---|
| agent | spawn, list, terminate, status | Phase 4 |
| swarm | init, status, scale | Phase 5 |
| memory | store, search, list, delete | Phase 6 |
| config | load, save, validate | Phase 1 |
| hooks | pre-edit, post-edit, pre-command, post-command, route, metrics, list | Phase 9 |
| tasks | create, list, status, cancel, assign, update, dependencies, results | Phase 3 |
| system | status, metrics, health, info | Phase 1 |
| session | save, restore, list | Phase 1 |
| worker | dispatch, status, cancel, triggers, results, stats | Phase 9 |
| sona | trajectory/begin, trajectory/step, trajectory/end, pattern/find, stats | Phase 8 |
| federation | status, spawn-ephemeral, broadcast, propose, vote | Phase 13 |

## agent/spawn

```json
{
  "name": "agent/spawn",
  "arguments": {
    "agentType": "coder",
    "task": "write a login function",
    "namespace": "auth-feature",
    "maxTokens": 4096
  }
}
```

Returns: `{ id, type, status, startedAt }`

## agent/list

```json
{ "name": "agent/list", "arguments": {} }
```

Returns: `{ agents: [{ id, type, status, currentTask }] }`

## agent/terminate

```json
{ "name": "agent/terminate", "arguments": { "agentId": "agent-abc123" } }
```

## swarm/init

```json
{
  "name": "swarm/init",
  "arguments": {
    "topology": "hierarchical",
    "maxAgents": 5,
    "config": {
      "consensusMechanism": "majority",
      "autoScaling": true
    }
  }
}
```

Returns: `{ swarmId, topology, config, initializedAt }`

## memory/store

```json
{
  "name": "memory/store",
  "arguments": {
    "content": "JWT tokens expire after 24 hours",
    "type": "decision",
    "namespace": "auth",
    "agentId": "agent-001"
  }
}
```

## memory/search

```json
{
  "name": "memory/search",
  "arguments": {
    "query": "how does authentication work?",
    "namespace": "auth",
    "topK": 5,
    "threshold": 0.7
  }
}
```

Returns: `{ results: [{ id, content, similarity, type, namespace }] }`

## tasks/create

```json
{
  "name": "tasks/create",
  "arguments": {
    "description": "build login feature with tests",
    "type": "code",
    "priority": "high"
  }
}
```

Returns: `{ id, description, status, assignedAgents, routeResult }`

## sona/trajectory/begin

```json
{
  "name": "sona/trajectory/begin",
  "arguments": {
    "agentType": "coder",
    "context": { "task": "login feature" }
  }
}
```

Returns: `{ trajectoryId, startedAt }`

## sona/pattern/find

```json
{
  "name": "sona/pattern/find",
  "arguments": {
    "query": "implement authentication",
    "topK": 3,
    "threshold": 0.7
  }
}
```

Returns: `{ patterns: [{ id, content, confidence, similarity }] }`

## worker/dispatch

```json
{
  "name": "worker/dispatch",
  "arguments": {
    "workerType": "audit",
    "context": { "file": "src/auth.ts" }
  }
}
```

## system/health

```json
{ "name": "system/health", "arguments": {} }
```

Returns: `{ healthy, metrics: { registeredTools, activeSessions, totalRequests } }`
