# Phase 13 — Federation

## Goal
Build the federation system that lets Buddy agents on different machines collaborate securely with zero-trust identity.

## What You're Building

```
src/federation/
├── federation-hub.ts
├── identity.ts
├── trust-manager.ts
├── pii-pipeline.ts
├── transport.ts
└── types.ts
```

## How Federation Works

```
Machine A (Your Buddy)          Machine B (Team Member's Buddy)
        │                                    │
   federation/init                      federation/init
        │                                    │
   Generate keypair                    Generate keypair
   (ed25519)                           (ed25519)
        │                                    │
        └──────── WebSocket ─────────────────┘
                      │
              Identity handshake:
              A signs challenge with private key
              B verifies with A's public key
                      │
              Trust level: UNTRUSTED (starts here)
                      │
              A sends task to B:
              1. Strip PII from message
              2. Sign message
              3. Send over WebSocket
                      │
              B receives:
              1. Verify signature
              2. Check trust level
              3. Execute if trusted enough
                      │
              B completes task, sends result back
                      │
              Trust score increases (successful collaboration)
```

## Step 1 — Types (types.ts)

```typescript
type TrustLevel = 'untrusted' | 'low' | 'medium' | 'high' | 'verified'

interface FederationPeer {
  id: string
  name: string
  publicKey: string
  endpoint: string      // WebSocket URL
  trustLevel: TrustLevel
  trustScore: number    // 0-1
  connectedAt?: Date
  lastSeenAt?: Date
  stats: PeerStats
}

interface FederationMessage {
  id: string
  from: string          // peer ID
  to: string            // peer ID
  type: 'task' | 'result' | 'heartbeat' | 'discovery' | 'vote'
  payload: unknown      // PII-stripped content
  signature: string     // ed25519 signature
  timestamp: Date
}

interface PeerStats {
  tasksSent: number
  tasksReceived: number
  successfulTasks: number
  failedTasks: number
  avgResponseTime: number
}
```

## Step 2 — Identity (identity.ts)

```typescript
class Identity {
  private keypair: { publicKey: string; privateKey: string }

  // Generate new keypair
  static generate(): Identity

  // Load from disk
  static load(path: string): Identity

  // Save to disk
  save(path: string): void

  // Sign a message
  sign(message: string): string

  // Verify a signature
  verify(message: string, signature: string, publicKey: string): boolean

  getPublicKey(): string
  getId(): string  // hash of public key
}
```

## Step 3 — Trust Manager (trust-manager.ts)

```typescript
class TrustManager {
  private peers: Map<string, FederationPeer>

  // Trust score formula (same as Ruflo):
  // score = 0.4×successRate + 0.2×uptime + 0.2×threatScore + 0.2×integrity

  // Calculate trust score for a peer
  calculateScore(peer: FederationPeer): number

  // Get trust level from score
  getTrustLevel(score: number): TrustLevel

  // Update trust after interaction
  recordInteraction(peerId: string, success: boolean, threatDetected: boolean): void

  // Upgrade trust level (requires history)
  upgrade(peerId: string): boolean

  // Downgrade trust immediately (on bad behavior)
  downgrade(peerId: string, reason: string): void

  // Check if peer can perform action at their trust level
  canPerform(peerId: string, action: FederationAction): boolean
}

type FederationAction =
  | 'send-task'
  | 'receive-task'
  | 'access-memory'
  | 'spawn-agent'
  | 'read-discovery'

// Trust level permissions
const TRUST_PERMISSIONS: Record<TrustLevel, FederationAction[]> = {
  untrusted: ['read-discovery'],
  low:       ['read-discovery', 'send-task'],
  medium:    ['read-discovery', 'send-task', 'receive-task'],
  high:      ['read-discovery', 'send-task', 'receive-task', 'spawn-agent'],
  verified:  ['read-discovery', 'send-task', 'receive-task', 'spawn-agent', 'access-memory'],
}
```

## Step 4 — PII Pipeline (pii-pipeline.ts)

Strip PII before any data leaves your machine:

```typescript
class PIIPipeline {
  constructor(private detector: PIIDetector)

  // Process outbound message — strip PII
  processOutbound(message: FederationMessage): FederationMessage

  // Process inbound message — validate no PII leaked
  processInbound(message: FederationMessage): FederationMessage

  // Get pipeline stats
  getStats(): { stripped: number; blocked: number }
}
```

## Step 5 — Transport (transport.ts)

WebSocket-based peer-to-peer transport:

```typescript
class FederationTransport {
  private server: WebSocketServer
  private connections: Map<string, WebSocket>

  async listen(port: number): Promise<void>
  async connect(endpoint: string): Promise<void>
  async disconnect(peerId: string): Promise<void>

  async send(peerId: string, message: FederationMessage): Promise<void>
  async broadcast(message: FederationMessage): Promise<void>

  onMessage(handler: (peerId: string, message: FederationMessage) => void): void
  onConnect(handler: (peerId: string) => void): void
  onDisconnect(handler: (peerId: string) => void): void
}
```

## Step 6 — Federation Hub (federation-hub.ts)

Main entry point:

```typescript
class FederationHub {
  constructor(
    private identity: Identity,
    private trustManager: TrustManager,
    private piiPipeline: PIIPipeline,
    private transport: FederationTransport,
    private agentManager: AgentManager
  )

  async initialize(): Promise<void>
  async join(endpoint: string): Promise<FederationPeer>
  async leave(peerId: string): Promise<void>

  // Send task to remote peer
  async sendTask(peerId: string, task: string): Promise<unknown>

  // Spawn ephemeral agent on remote peer
  async spawnEphemeral(peerId: string, agentType: AgentType): Promise<string>

  // Broadcast to all peers
  async broadcast(message: unknown): Promise<void>

  getPeers(): FederationPeer[]
  getStatus(): FederationStatus
}
```

## Acceptance Criteria

- [ ] Keypair generation and persistence works
- [ ] Two Buddy instances can connect via WebSocket
- [ ] Identity handshake verifies both sides
- [ ] PII stripped from all outbound messages
- [ ] Trust score updates after each interaction
- [ ] Trust level controls what actions are allowed
- [ ] federation/* MCP tools use real FederationHub
- [ ] All tests pass

## Next Phase

Once Phase 13 is complete → [Phase 14: VS Code Extension](phase-14-vscode-copilot.md)
