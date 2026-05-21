# API Reference

## MCP Server API

### Initialize

```json
Request:
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "clientInfo": { "name": "buddy-vscode", "version": "0.1.0" }
  }
}

Response:
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": { "major": 2024, "minor": 11, "patch": 5 },
    "capabilities": { "tools": { "listChanged": true } },
    "serverInfo": { "name": "Buddy MCP Server", "version": "1.0.0" }
  }
}
```

### List Tools

```json
Request:
{ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }

Response:
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "tools": [
      {
        "name": "agent/spawn",
        "description": "Spawn a new agent",
        "inputSchema": { "type": "object", "properties": { ... } }
      }
    ]
  }
}
```

### Call Tool

```json
Request:
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "agent/spawn",
    "arguments": { "agentType": "coder" }
  }
}

Response:
{
  "jsonrpc": "2.0",
  "id": 3,
  "result": {
    "id": "agent-abc123",
    "type": "coder",
    "status": "idle",
    "startedAt": "2024-01-01T00:00:00Z"
  }
}
```

### Error Response

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "error": {
    "code": -32602,
    "message": "Invalid params: agentType is required"
  }
}
```

## Error Codes

| Code | Name | Description |
|---|---|---|
| -32700 | Parse Error | Invalid JSON |
| -32600 | Invalid Request | Not a valid JSON-RPC request |
| -32601 | Method Not Found | Method does not exist |
| -32602 | Invalid Params | Invalid method parameters |
| -32603 | Internal Error | Internal server error |
| -32000 | Server Not Initialized | Call initialize first |

## HTTP Transport Endpoints

| Endpoint | Method | Description |
|---|---|---|
| /rpc | POST | JSON-RPC endpoint |
| /health | GET | Health check |
| /metrics | GET | Server metrics |

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| BUDDY_MCP_PORT | 3000 | MCP server HTTP port |
| BUDDY_MCP_TRANSPORT | stdio | Transport type |
| BUDDY_LOG_LEVEL | info | Log level |
| BUDDY_MEMORY_PATH | .buddy/memory | Memory storage path |
| BUDDY_CACHE_PATH | .buddy/cache | Cache storage path |
| OPENAI_API_KEY | - | OpenAI/Copilot API key |
| OLLAMA_HOST | http://localhost:11434 | Ollama server URL |
| BUDDY_MAX_AGENTS | 20 | Max concurrent agents |
| BUDDY_SONA_ENABLED | true | Enable SONA learning |

## CLI Commands

```bash
# Start MCP server
npx tsx src/mcp/server-entry.ts [options]

Options:
  --transport <type>   stdio | http | websocket (default: stdio)
  --host <host>        Server host (default: localhost)
  --port <port>        Server port (default: 3000)
  --log-level <level>  debug | info | warn | error (default: info)
  --help               Show help
```

## Storage Layout

```
.buddy/
├── memory/
│   ├── buddy.db              ← SQLite database
│   └── vectors/              ← LanceDB vector store
├── cache/
│   └── embeddings/           ← Embedding cache
├── intelligence/
│   └── sona-state.json       ← SONA learning state
├── router/
│   └── bandit-stats.json     ← Router learning stats
├── federation/
│   ├── identity.json         ← Keypair (keep private!)
│   └── peers.json            ← Known peers
├── sessions/
│   └── *.json                ← Saved sessions
└── logs/
    ├── server.log
    └── agents/
        └── *.log
```
