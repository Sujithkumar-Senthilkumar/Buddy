# Phase 13 â€” Federation

## Status
Not started. Uses `@claude-flow/plugin-agent-federation` (same npm package Ruflo uses) instead of building from scratch. Buddy only builds a thin adapter layer on top.

## Goal
Enable Buddy agents on different machines to collaborate securely â€” share tasks, spawn remote agents, access federated memory â€” with zero-trust identity, PII-gated data flow, and compliance-grade audit trails.

## Why NOT Build From Scratch

`@claude-flow/plugin-agent-federation` (`npm show` â†’ `1.0.0-alpha.16`, MIT) already ships the entire federation engine as importable TypeScript classes:

| Package Export | What It Provides |
|---|---|
| `FederationCoordinator` | Main orchestrator â€” init, join, send, leave |
| `FederationNode` | Peer entity with full lifecycle |
| `FederationNodeState` | Peer state machine: `ACTIVE â†’ SUSPENDED â†’ EVICTED` |
| `FederationBreakerService` | ADR-097 budget circuit breaker (maxHops, maxTokens, maxUsd) |
| `TrustLevel` + `TrustEvaluator` | 5-tier trust scoring with `CAPABILITY_GATES` |
| `PIIPipelineService` | 14-type PII detection with per-trust-level policies |
| `HandshakeService` | ed25519 identity handshake |
| `DiscoveryService` | Peer discovery (static, DNS-SD) |
| `AuditService` | HIPAA/SOC2/GDPR compliance audit trails |
| `PolicyEngine` | What each trust level is allowed to do |
| `FederationEnvelope` | HMAC-signed message envelopes |

Ruflo uses this same package via `npx -y -p @claude-flow/plugin-agent-federation@latest ruflo-federation <cmd>` (prompt-driven CLI). Buddy uses it **programmatically** â€” import the classes directly and wire them to the MCP tools.

**What Buddy still needs to build (thin adapter layer only):**

```
src/federation/
â”œâ”€â”€ types.ts              â† Buddy-specific types + re-exports from package
â”œâ”€â”€ transport.ts          â† WebSocket transport adapter (the package needs one)
â”œâ”€â”€ federation-hub.ts     â† Wires FederationCoordinator to Buddy's MCP tools
â””â”€â”€ index.ts              â† Public exports
```

---

## How Federation Works â€” Real Example

### Scenario: You and your teammate are both running Buddy on separate machines

```
Your Machine (Machine A)                  Teammate's Machine (Machine B)
  VS Code + Buddy running                   VS Code + Buddy running
  Port 7700 listening                       Port 7700 listening
```

**Step 1 â€” Init (one time per machine)**
```
You run: federation/init
  â†’ Generates ed25519 keypair  (private key stays on your disk, never leaves)
  â†’ Node ID = SHA-256 hash of your public key = "node-a8f3c2..."
  â†’ Saves to .buddy/federation/identity.json
```

**Step 2 â€” Join (connect to teammate)**
```
You run: federation/join  ws://teammate-ip:7700

  Machine A                               Machine B
      â”‚                                       â”‚
      â”‚â”€â”€â”€â”€ WebSocket connect â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–¶â”‚
      â”‚                                       â”‚
      â”‚â—€â”€â”€â”€ Challenge: "prove you are A" â”€â”€â”€â”€â”€â”‚
      â”‚                                       â”‚
      â”‚â”€â”€â”€â”€ Signed challenge (ed25519) â”€â”€â”€â”€â”€â”€â”€â–¶â”‚
      â”‚                                       â”‚
      â”‚â—€â”€â”€â”€ B's public key + signed reply â”€â”€â”€â”€â”‚
      â”‚                                       â”‚
  Both peers verified. Trust = UNTRUSTED (level 0)
```

**Step 3 â€” Trust climbs automatically**
```
You send 5 tasks. All succeed. No threats detected.
Trust score = 0.4Ã—1.0 + 0.2Ã—1.0 + 0.2Ã—1.0 + 0.2Ã—1.0 = 1.0
             successRate  uptime  threatScore  integrity

Trust level â†’ ATTESTED (level 2)
Teammate can now: receive tasks, query your memory (redacted)
```

**Step 4 â€” Send a task to teammate's agents**
```
You: "Run the security audit on the auth module â€” send to teammate"

Buddy on your machine:
  1. Strip PII from the task description (emails, tokens, paths â†’ [REDACTED])
  2. Wrap in HMAC-signed FederationEnvelope
  3. Check budget: maxHops=3, maxTokens=50000 (prevent runaway delegation)
  4. Send over WebSocket

Buddy on teammate's machine:
  5. Verify HMAC signature
  6. Check your trust level â†’ ATTESTED â†’ allowed to receive tasks âœ…
  7. Run AI Defence gate: scan for prompt injection
  8. Spin up security agent locally, run audit
  9. Return result back to you
```

**Step 5 â€” What happens if teammate goes rogue / gets compromised**
```
Threat detected in 2 messages within 1 hour
â†’ IMMEDIATE auto-downgrade to UNTRUSTED
â†’ Peer state transitions: ACTIVE â†’ SUSPENDED (5 min cooldown)
â†’ If repeated: ACTIVE â†’ EVICTED (permanent, requires manual re-init)
â†’ All sends to that peer fail instantly with "PEER_SUSPENDED" / "PEER_EVICTED"
â†’ Audit log entry written (HIPAA/SOC2/GDPR compliant)
```

### Why Is This Useful for Buddy?

| Without Federation | With Federation |
|---|---|
| Your Copilot agents only run on your machine | Your agents can delegate to a teammate's machine |
| If your machine is slow or busy, tasks queue up | Off-load heavy tasks to a faster remote machine |
| Each developer has their own isolated Buddy | Team shares a federated agent network |
| No cross-machine memory | Access teammate's memory (if they grant `verified` trust) |
| Single point of failure | If your Buddy is down, team can still route to another node |

---

## Architecture

```
â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
â”‚                    Buddy MCP Tools                       â”‚
â”‚   federation/init  join  send  peers  status  audit      â”‚
â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                           â”‚
â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–¼â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
â”‚              FederationHub (src/federation/hub.ts)        â”‚
â”‚  Thin adapter â€” delegates to FederationCoordinator        â”‚
â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                           â”‚
â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–¼â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
â”‚       @claude-flow/plugin-agent-federation (npm)          â”‚
â”‚                                                           â”‚
â”‚  FederationCoordinator                                    â”‚
â”‚    â”œâ”€â”€ DiscoveryService    (peer discovery)               â”‚
â”‚    â”œâ”€â”€ HandshakeService    (ed25519 identity)             â”‚
â”‚    â”œâ”€â”€ PIIPipelineService  (14-type PII strip)            â”‚
â”‚    â”œâ”€â”€ TrustEvaluator      (5-tier scoring)               â”‚
â”‚    â”œâ”€â”€ PolicyEngine        (capability gates)             â”‚
â”‚    â”œâ”€â”€ AuditService        (HIPAA/SOC2/GDPR logs)         â”‚
â”‚    â”œâ”€â”€ FederationBreakerService  (ADR-097 budget)         â”‚
â”‚    â””â”€â”€ RoutingService      (message routing)              â”‚
â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                           â”‚
â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–¼â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
â”‚              Transport (src/federation/transport.ts)      â”‚
â”‚              WebSocket adapter (built by Buddy)           â”‚
â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
```

---

## 5-Tier Trust Model

| Level | Name | Score Range | What They Can Do |
|---|---|---|---|
| 0 | `UNTRUSTED` | 0.0â€“0.2 | Discovery only â€” see that you exist |
| 1 | `VERIFIED` | 0.2â€“0.4 | Status ping, health check |
| 2 | `ATTESTED` | 0.4â€“0.6 | Send/receive tasks, query memory (redacted) |
| 3 | `TRUSTED` | 0.6â€“0.8 | Share full context, collaborative execution |
| 4 | `PRIVILEGED` | 0.8â€“1.0 | Full memory access, remote agent spawning |

**Trust Score Formula** (same as Ruflo):
$$score = 0.4 \times successRate + 0.2 \times uptime + 0.2 \times (1 - threatPenalty) + 0.2 \times integrity$$

**Auto-downgrade triggers (immediate â†’ UNTRUSTED):**
- 2+ threat detections within 1 hour
- Any HMAC verification failure
- Session hijack attempt detected

**Peer State Machine:**
```
ACTIVE â”€â”€(2+ threats / HMAC fail)â”€â”€â–¶ SUSPENDED (5 min cooldown)
   â–²                                      â”‚
   â””â”€â”€â”€â”€â”€â”€â”€â”€ manual re-admit â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                                          â”‚
                                          â–¼ (repeated bad behavior)
                                       EVICTED (permanent until re-init)
```

---

## Budget Circuit Breaker (ADR-097)

Every `federation/send` call carries budget limits to prevent runaway recursive delegation:

```typescript
federation.sendMessage(targetNodeId, 'task-assignment', payload, {
  maxHops:     3,        // max chain length (default 8, 0 = no delegation)
  maxTokens:   50000,    // cumulative token cap across all hops
  maxUsd:      0.25,     // cumulative USD cap
  hopCount:    0,        // current hop depth (auto-incremented)
  spentTokens: 0,        // tokens already spent in prior legs
  spentUsd:    0,        // USD already spent in prior legs
})
```

When limits exceeded, constant-string errors fire (no oracle leak):
- `HOP_LIMIT_EXCEEDED`
- `BUDGET_EXCEEDED`
- `INVALID_BUDGET`
- `PEER_SUSPENDED`
- `PEER_EVICTED`

---

## Dependencies

```bash
pnpm add @claude-flow/plugin-agent-federation ws
pnpm add -D @types/ws
```

> The package uses `@noble/ed25519` for cryptography (already bundled as its only dependency).
> The transport layer (`agentic-flow` / `midstreamer`) is a peer dep for the CLI mode only.
> Buddy's programmatic usage wires its own WebSocket transport directly.

---

## What Buddy Builds (Adapter Layer Only)

### types.ts
Re-export package types + add Buddy-specific wrappers:
```typescript
export type { TrustLevel, FederationPeer, FederationMessage } from '@claude-flow/plugin-agent-federation'

export interface BuddyFederationConfig {
  nodeId: string
  endpoint: string          // ws://host:port
  identityPath: string      // path to .buddy/federation/identity.json
  defaultMaxHops: number    // default: 8
  defaultMaxTokens?: number
  defaultMaxUsd?: number
  complianceMode?: 'hipaa' | 'soc2' | 'gdpr' | 'none'
}
```

### transport.ts
WebSocket adapter that the package's `RoutingService` uses:
```typescript
import { WebSocketServer, WebSocket } from 'ws'

export class BuddyFederationTransport {
  async listen(port: number): Promise<void>
  async connect(endpoint: string): Promise<WebSocket>
  async disconnect(peerId: string): Promise<void>
  onMessage(handler: (peerId: string, raw: Buffer) => void): void
}
```

### federation-hub.ts
Thin adapter: wires `FederationCoordinator` â†’ Buddy's MCP tools:
```typescript
import {
  FederationCoordinator,
  TrustEvaluator,
  PIIPipelineService,
  AuditService,
  HandshakeService,
  DiscoveryService,
  RoutingService,
  PolicyEngine,
  FederationBreakerService,
} from '@claude-flow/plugin-agent-federation'
import type { BuddyFederationConfig } from './types.js'

export class FederationHub {
  private coordinator: FederationCoordinator

  static async create(config: BuddyFederationConfig): Promise<FederationHub>

  async initialize(): Promise<void>
  async join(endpoint: string): Promise<void>
  async leave(peerId: string): Promise<void>
  async sendTask(peerId: string, task: string, budget?: BudgetOptions): Promise<unknown>
  async spawnRemoteAgent(peerId: string, agentType: string): Promise<string>
  async broadcast(message: unknown): Promise<void>
  getPeers(): FederationPeer[]
  getStatus(): FederationStatus
  getAuditLog(options?: AuditOptions): AuditEntry[]
}
```

---

## MCP Tools Wired to FederationHub

| Tool | FederationHub method |
|---|---|
| `federation/init` | `FederationHub.create()` â†’ `hub.initialize()` |
| `federation/join` | `hub.join(endpoint)` |
| `federation/leave` | `hub.leave(peerId)` |
| `federation/peers` | `hub.getPeers()` |
| `federation/send` | `hub.sendTask(peerId, task, budget)` |
| `federation/status` | `hub.getStatus()` |
| `federation/audit` | `hub.getAuditLog({ compliance })` |
| `federation/trust` | `hub.getPeers()` â†’ trust score details |

---

## Acceptance Criteria

- [ ] `pnpm add @claude-flow/plugin-agent-federation` installs without error
- [ ] `FederationHub.create()` boots FederationCoordinator with WebSocket transport
- [ ] Two Buddy instances connect and complete identity handshake
- [ ] PII is stripped from all outbound messages before sending
- [ ] Trust score updates correctly after each interaction
- [ ] Budget limits enforced â€” `HOP_LIMIT_EXCEEDED` fires when maxHops breached
- [ ] Peer auto-downgrades to UNTRUSTED on threat detection
- [ ] ACTIVE â†’ SUSPENDED â†’ EVICTED state machine works correctly
- [ ] Audit log written for every federation event
- [ ] All `federation/*` MCP tools return correct results
- [ ] All tests pass

## Next Phase

Once Phase 13 is complete â†’ [Phase 14: VS Code Extension](phase-14-vscode-copilot.md)




Three concrete daily situations where this matters:
Situation 1 — Your laptop is slow

You're on a weak laptop. You have a beefy work PC at home that's idle.
Without federation: your laptop struggles with 10 agents.
With federation: you delegate the heavy agents to your home PC over WebSocket.
Your laptop stays cool. Work finishes fast.

Situation 2 — Team working on the same project

You're building the frontend. Your teammate is the backend expert and their Buddy has been trained on the backend codebase for weeks (memory full of patterns).
Without federation: your Buddy knows nothing about the backend.
With federation: you delegate backend tasks to their Buddy which already has context. You get expert results instantly.

Situation 3 — One task needs more agents than one machine can handle

You say: "Refactor the entire codebase — 200 files"
Without federation: your Buddy can spawn maybe 20 agents. It processes 200 files in 10 batches, one after another.
With federation: 5 machines × 20 agents = 100 agents working in parallel. All 200 files done at once.