/**
 * Buddy Federation — FederationHub (Phase 13)
 *
 * Main entry point for the federation system. Wires all services from
 * @claude-flow/plugin-agent-federation using the same pattern as
 * AgentFederationPlugin.initialize(), but:
 *
 *   1. Uses BuddyWsTransport (real ws WebSocket) instead of agentic-flow/
 *      midstreamer (not installed). The transport is injected directly into
 *      the RoutingService.sendToNode closure — no external loader needed.
 *
 *   2. Persists the ed25519 keypair to .buddy/federation/ instead of
 *      .claude-flow/federation/.
 *
 *   3. Exposes a clean Buddy-facing API used by src/tools/federation-tools.ts.
 *
 * Crypto: @noble/ed25519 v2 (bundled dependency of the federation package).
 * ed.etc.sha512Sync must be wired for Node.js — done at module load time.
 */

// ── Wire sha512Sync before any ed25519 operation ─────────────────────────────
import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(ed.etc as any).sha512Sync = (...m: Uint8Array[]) => {
  const h = createHash('sha512');
  for (const x of m) h.update(x);
  return h.digest();
};

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { getBuddyDir } from '../utils/workspace-root.js';

import {
  FederationCoordinator,
  DiscoveryService,
  HandshakeService,
  RoutingService,
  AuditService,
  PIIPipelineService,
  TrustEvaluator,
  PolicyEngine,
  FederationBreakerService,
  FederationNodeState,
  TrustLevel,
  getTrustLevelLabel,
  type FederationAuditEvent,
  type FederationEnvelope,
  type PIIScanAction,
} from '@claude-flow/plugin-agent-federation';

import { BuddyWsTransport } from './transport.js';
import type {
  BuddyFederationConfig,
  FederationPeerInfo,
  FederationStatus,
  BudgetOptions,
  SendTaskResult,
  AuditEntry,
  AuditQueryOptions,
  AgentWireMessage,
} from './types.js';

// ============================================================================
// Persisted Key Format
// ============================================================================

interface PersistedKey {
  nodeId: string;
  privateKey: string;   // hex
  publicKey: string;    // hex
  createdAt: string;
}

// ============================================================================
// FederationHub
// ============================================================================

/**
 * FederationHub — orchestrates all federation services for Buddy.
 *
 * Usage:
 *   const hub = await FederationHub.create({ endpoint: 'ws://localhost:7700', port: 7700 })
 *   await hub.join('ws://teammate:7700')
 *   const result = await hub.sendTask('node-abc123', 'run security audit on auth.ts')
 */
export class FederationHub extends EventEmitter {
  private coordinator: FederationCoordinator | null = null;
  private discovery: DiscoveryService | null = null;
  private breaker: FederationBreakerService | null = null;
  private breakerTimer: ReturnType<typeof setInterval> | null = null;
  private transport: BuddyWsTransport | null = null;
  private readonly auditStore: FederationAuditEvent[] = [];
  private cfg!: Required<BuddyFederationConfig>;
  private _nodeId = '';
  private _publicKeyHex = '';
  private _initialized = false;

  private constructor() {
    super();
  }

  // --------------------------------------------------------------------------
  // Factory
  // --------------------------------------------------------------------------

  /**
   * Create and boot a FederationHub.
   * Generates or loads an ed25519 keypair, wires all services, starts
   * the WebSocket transport (if config.port is set), and publishes the
   * local node manifest.
   */
  static async create(config: BuddyFederationConfig): Promise<FederationHub> {
    const hub = new FederationHub();
    await hub._initialize(config);
    return hub;
  }

  // --------------------------------------------------------------------------
  // Public API
  // --------------------------------------------------------------------------

  /** Connect to a remote Buddy node. Performs ed25519 handshake. */
  async join(endpoint: string): Promise<FederationPeerInfo> {
    this._require();
    const session = await this.coordinator!.joinPeer(endpoint);
    const node = this.discovery!.getPeer(session.remoteNodeId);
    if (!node) throw new Error(`Peer not found after join: ${session.remoteNodeId}`);
    return this._nodeToInfo(node);
  }

  /** Disconnect from a peer and remove them from the registry. */
  async leave(nodeId: string): Promise<void> {
    this._require();
    await this.coordinator!.leavePeer(nodeId);
  }

  /**
   * Send a task to a remote Buddy node.
   * PII is stripped before sending. Budget limits are enforced.
   */
  async sendTask(
    nodeId: string,
    task: string,
    budget?: BudgetOptions,
  ): Promise<SendTaskResult> {
    this._require();
    const result = await this.coordinator!.sendMessage(
      nodeId,
      'task-assignment',
      { task },
      {
        maxHops:  budget?.maxHops  ?? this.cfg.defaultMaxHops,
        hopCount: budget?.hopCount ?? 0,
        budget: {
          maxTokens: budget?.maxTokens ?? (this.cfg.defaultMaxTokens || undefined),
          maxUsd:    budget?.maxUsd    ?? (this.cfg.defaultMaxUsd    || undefined),
        },
        spent: {
          tokens: budget?.spentTokens ?? 0,
          usd:    budget?.spentUsd    ?? 0,
        },
      },
    );
    return result as SendTaskResult;
  }

  /**
   * Spawn an ephemeral agent on a remote Buddy node.
   * Requires PRIVILEGED trust level on that peer.
   */
  async spawnRemoteAgent(nodeId: string, agentType: string): Promise<string> {
    this._require();
    const result = await this.coordinator!.sendMessage(
      nodeId,
      'agent-spawn',
      { agentType },
      { maxHops: 1 },
    );
    return (result as { envelopeId: string }).envelopeId ?? '';
  }

  /** Broadcast a message to all ACTIVE peers. */
  async broadcast(payload: unknown): Promise<void> {
    this._require();
    const peers = this.getPeers().filter(p => p.state === 'ACTIVE');
    await Promise.allSettled(
      peers.map(p =>
        this.coordinator!.sendMessage(p.nodeId, 'status-broadcast', payload, { maxHops: 1 }),
      ),
    );
  }

  /** List all known peers with their current trust levels and state. */
  getPeers(): FederationPeerInfo[] {
    if (!this.coordinator) return [];
    return this.coordinator.listPeers().map(n => this._nodeToInfo(n));
  }

  /** Full status snapshot. */
  getStatus(): FederationStatus {
    const peers = this.getPeers();
    return {
      nodeId:         this._nodeId,
      endpoint:       this.cfg.endpoint,
      initialized:    this._initialized,
      healthy:        this._initialized && this.coordinator?.getStatus().healthy === true,
      listeningPort:  this.transport?.getListenPort() ?? undefined,
      peers,
      activeSessions: peers.filter(p => p.state === 'ACTIVE').length,
      complianceMode: this.cfg.complianceMode,
    };
  }

  /** Query the in-memory audit log. */
  getAuditLog(options: AuditQueryOptions = {}): FederationAuditEvent[] {
    let entries = this.auditStore;

    if (options.eventType) {
      entries = entries.filter(e => e.eventType === options.eventType);
    }
    if (options.severity) {
      entries = entries.filter(e => e.severity === options.severity);
    }
    if (options.since) {
      const since = new Date(options.since).getTime();
      entries = entries.filter(e => new Date(e.timestamp).getTime() >= since);
    }

    const limit = options.limit ?? 100;
    return entries.slice(-limit);
  }

  /** Shut down the hub: disconnect all peers, close transport. */
  async shutdown(): Promise<void> {
    if (this.breakerTimer) {
      clearInterval(this.breakerTimer);
      this.breakerTimer = null;
    }
    if (this.discovery) {
      this.discovery.stopPeriodicDiscovery();
    }
    if (this.coordinator) {
      await this.coordinator.shutdown();
      this.coordinator = null;
    }
    if (this.transport) {
      await this.transport.close();
      this.transport = null;
    }
    this._initialized = false;
    this.emit('shutdown');
  }

  // --------------------------------------------------------------------------
  // Initialization (mirrors AgentFederationPlugin.initialize)
  // --------------------------------------------------------------------------

  private async _initialize(config: BuddyFederationConfig): Promise<void> {
    // Apply defaults
    this.cfg = {
      nodeId:           config.nodeId ?? '',
      endpoint:         config.endpoint,
      port:             config.port ?? 0,
      host:             config.host ?? '0.0.0.0',
      identityDir:      config.identityDir ?? getBuddyDir('federation'),
      staticPeers:      config.staticPeers ?? [],
      defaultMaxHops:   config.defaultMaxHops ?? 8,
      defaultMaxTokens: config.defaultMaxTokens ?? 0,  // 0 = unbounded
      defaultMaxUsd:    config.defaultMaxUsd    ?? 0,
      complianceMode:   config.complianceMode   ?? 'none',
      hashSalt:         config.hashSalt         ?? '',
    };

    // ── 1. Load or generate ed25519 keypair ───────────────────────────────
    const { nodeId, privateKey, publicKeyHex } = await this._loadOrCreateKey();
    this._nodeId        = nodeId;
    this._publicKeyHex  = publicKeyHex;
    if (!this.cfg.hashSalt) this.cfg.hashSalt = `salt-${nodeId}`;

    // ── 2. Crypto helpers ─────────────────────────────────────────────────
    const signBytes = (msg: string): string => {
      const sig = ed.sign(new TextEncoder().encode(msg), privateKey);
      return Buffer.from(sig).toString('hex');
    };

    const verifyBytes = (msg: string, sigHex: string, peerPubKeyHex: string): boolean => {
      try {
        if (!sigHex || !peerPubKeyHex) return false;
        return ed.verify(
          Buffer.from(sigHex,        'hex'),
          new TextEncoder().encode(msg),
          Buffer.from(peerPubKeyHex, 'hex'),
        );
      } catch {
        return false;
      }
    };

    // Deterministic JSON canonicalization (sorts keys, excludes "signature")
    const canonicalize = (obj: Record<string, unknown>): string => {
      const stripped: Record<string, unknown> = {};
      for (const k of Object.keys(obj).sort()) {
        if (k === 'signature') continue;
        const v = obj[k];
        stripped[k] = v && typeof v === 'object' && !Array.isArray(v)
          ? JSON.parse(canonicalize(v as Record<string, unknown>))
          : v;
      }
      return JSON.stringify(stripped);
    };

    // Shared ID generator
    const generateId = (): string =>
      `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;

    // ── 3. Discovery Service ──────────────────────────────────────────────
    const discovery = new DiscoveryService(
      {
        signManifest:   async (manifest) => signBytes(canonicalize(manifest as unknown as Record<string, unknown>)),
        verifyManifest: async (manifest) => {
          const m = manifest as unknown as Record<string, unknown>;
          const pub = m['publicKey'] as string;
          const sig = m['signature'] as string;
          if (!pub || !sig) return false;
          return verifyBytes(canonicalize(m), sig, pub);
        },
        onPeerDiscovered: (node) => {
          this.emit('peer:discovered', { nodeId: node.nodeId, endpoint: node.endpoint });
        },
      },
      { staticPeers: this.cfg.staticPeers },
    );

    // ── 4. Handshake Service ──────────────────────────────────────────────
    const handshake = new HandshakeService(
      {
        generateSessionId:    generateId,
        generateSessionToken: () => `token-${generateId()}`,
        generateNonce:        () => `nonce-${randomBytes(8).toString('hex')}`,
        signChallenge:        async (nonce) => signBytes(nonce),
        verifySignature:      async (nonce, sig, peerPub) => verifyBytes(nonce, sig, peerPub),
        getLocalNodeId:       () => this._nodeId,
        getLocalPublicKey:    () => this._publicKeyHex,
        getLocalCapabilities: () => [
          'send', 'receive', 'query-redacted', 'status', 'ping', 'discovery',
        ],
      },
    );

    // ── 5. PII Pipeline ───────────────────────────────────────────────────
    const piiPipeline = new PIIPipelineService(
      {
        hashFunction: (val: string, salt: string) =>
          createHash('sha256').update(`${salt}:${val}`).digest('hex').slice(0, 16),
      },
      { hashSalt: this.cfg.hashSalt },
    );

    // ── 6. Audit Service ──────────────────────────────────────────────────
    const audit = new AuditService(
      {
        generateEventId: generateId,
        getLocalNodeId:  () => this._nodeId,
        persistEvent:    async (event) => {
          this.auditStore.push(event);
          // Keep last 1 000 events in memory
          if (this.auditStore.length > 1_000) this.auditStore.shift();
        },
        queryEvents: async (query) => {
          return this.auditStore
            .filter(e => {
              if (query.eventType && e.eventType !== query.eventType) return false;
              if (query.severity  && e.severity  !== query.severity)  return false;
              return true;
            })
            .slice(query.offset ?? 0, (query.offset ?? 0) + (query.limit ?? 100));
        },
        onAuditEvent: (event) => {
          this.emit('federation:audit', event);
        },
      },
      { complianceMode: this.cfg.complianceMode },
    );

    // ── 7. Trust Evaluator ────────────────────────────────────────────────
    const trustEvaluator = new TrustEvaluator({
      onTrustChange: (nid, result) => {
        const from = getTrustLevelLabel((result as { previousLevel: TrustLevel }).previousLevel);
        const to   = getTrustLevelLabel((result as { newLevel: TrustLevel }).newLevel);
        this.emit('peer:trust-change', { nodeId: nid, from, to });
      },
    });

    // ── 8. Policy Engine ──────────────────────────────────────────────────
    const policyEngine = new PolicyEngine({ checkClaim: () => true });

    // ── 9. WebSocket Transport ────────────────────────────────────────────
    this.transport = new BuddyWsTransport();

    if (this.cfg.port > 0) {
      await this.transport.listen(this.cfg.port, this.cfg.host);
    }

    // ── 10. Routing Service (wires transport.send) ────────────────────────
    const routing = new RoutingService({
      generateEnvelopeId: generateId,
      generateNonce: () => `nonce-${randomBytes(8).toString('hex')}`,

      // HMAC-style signing of the envelope payload
      signEnvelope: (payload: string, token: string) =>
        createHash('sha256').update(`${token}:${payload}`).digest('hex').slice(0, 16),

      verifyEnvelope: () => true, // inbound verify done in onMessage

      scanPii: (text: string, trustLevel: number) => {
        const result = piiPipeline.transform(text, trustLevel as TrustLevel);
        return {
          transformedText: result.transformedText,
          scanResult: {
            scanned:          true,
            piiFound:         result.detections.length > 0,
            detections:       result.detections.map(d => ({
              type:       d.type,
              action:     ((result.actionsApplied.find((a: { type: string }) => a.type === d.type) as { action: string } | undefined)?.action ?? 'pass') as PIIScanAction,
              confidence: d.confidence,
            })),
            actionsApplied:   result.actionsApplied.map((a: { action: string }) => a.action as PIIScanAction),
            scanDurationMs:   0,
          },
        };
      },

      sendToNode: async (targetNodeId: string, envelope: FederationEnvelope) => {
        const peer = discovery.getPeer(targetNodeId);
        if (!peer) {
          throw new Error(`PEER_UNKNOWN: ${targetNodeId}`);
        }

        // Strip protocol prefix → "host:port" for BuddyWsTransport
        const address = (peer.endpoint as string).replace(/^(?:[a-z]+:\/\/)?/, '');

        // Build and sign the wire message
        const baseMsg: AgentWireMessage = {
          id:   envelope.envelopeId,
          type: envelope.messageType,
          payload:  envelope.toJSON(),
          metadata: {
            sourceNodeId: this._nodeId,
            targetNodeId,
            sessionId:    envelope.sessionId,
          },
        };

        const canon = JSON.stringify(
          {
            id:       baseMsg.id,
            type:     baseMsg.type,
            payload:  baseMsg.payload,
            metadata: { ...baseMsg.metadata },
          },
          Object.keys({ id: 0, type: 0, payload: 0, metadata: 0 }),
        );
        const signature = signBytes(canon);

        const signed: AgentWireMessage = {
          ...baseMsg,
          metadata: { ...baseMsg.metadata, signature },
        };

        await this.transport!.send(address, signed);
      },

      getActiveSessions: () => this.coordinator?.getActiveSessions() ?? [],
      getLocalNodeId:    () => this._nodeId,
    });

    // ── 11. Budget circuit breaker (ADR-097) ─────────────────────────────
    const breakerService = new FederationBreakerService();
    this.breaker = breakerService;

    // ── 12. Store discovery service reference + FederationCoordinator ─────
    this.discovery = discovery;
    this.coordinator = new FederationCoordinator(
      {
        nodeId:       this._nodeId,
        publicKey:    this._publicKeyHex,
        endpoint:     this.cfg.endpoint,
        capabilities: ['send', 'receive', 'query-redacted', 'status', 'ping', 'discovery'],
      },
      discovery,
      handshake,
      routing,
      audit,
      piiPipeline,
      trustEvaluator,
      policyEngine,
      { breakerService },
    );

    // Renumber ── 13. Publish manifest + start discovery ─────────────────────
    // (── 12. Publish manifest + start discovery ──)
    await this.coordinator.initialize({
      nodeId:       this._nodeId,
      publicKey:    this._publicKeyHex,
      endpoint:     this.cfg.endpoint,
      capabilities: {
        agentTypes:              ['coder','tester','reviewer','architect','security','devops','researcher','docs','frontend','backend'],
        maxConcurrentSessions:   20,
        supportedProtocols:      ['websocket'],
        complianceModes:         this.cfg.complianceMode !== 'none' ? [this.cfg.complianceMode] : [],
      },
      version:   '0.1.0',
      timestamp: new Date().toISOString(),
    });

    // ── 13. Inbound dispatcher ────────────────────────────────────────────
    this.transport.onMessage(async (address, msg) => {
      const srcId = (msg.metadata?.['sourceNodeId'] as string) ?? address;
      const peer  = discovery.getPeer(srcId);

      // Reject unknown or evicted/suspended peers
      if (!peer) {
        await audit.log('message_rejected', { metadata: { reason: 'PEER_UNKNOWN', srcId } });
        return;
      }
      const state = peer.state as string;
      if (state === FederationNodeState.SUSPENDED || state === FederationNodeState.EVICTED) {
        await audit.log('message_rejected', {
          targetNodeId: srcId,
          metadata: { reason: `PEER_${state}` },
        });
        return;
      }

      // Verify ed25519 message signature
      const sigHex = msg.metadata?.['signature'] as string | undefined;
      if (sigHex) {
        const canon = JSON.stringify(
          { id: msg.id, type: msg.type, payload: msg.payload,
            metadata: { ...msg.metadata, signature: undefined } },
          Object.keys({ id: 0, type: 0, payload: 0, metadata: 0 }),
        );
        const valid = verifyBytes(canon, sigHex, peer.publicKey);
        if (!valid) {
          await audit.log('message_rejected', {
            targetNodeId: srcId,
            metadata: { reason: 'INVALID_SIGNATURE' },
          });
          // Record threat — may trigger auto-downgrade
          trustEvaluator.recordThreatDetection(srcId);
          return;
        }
      }

      await audit.log('message_received', { targetNodeId: srcId });
      this.emit('federation:inbound', { sourceNodeId: srcId, message: msg });
    });

    this._initialized = true;
    this.emit('initialized', { nodeId: this._nodeId });

    // ── 14. Start periodic peer discovery + breaker tick ────────────────────
    discovery.startPeriodicDiscovery();
    this.breakerTimer = setInterval(() => {
      if (!this.coordinator || !this.breaker) return;
      const nodes = this.coordinator.listPeers();
      this.breaker.tick(nodes);
    }, 60_000);
    this.breakerTimer.unref?.(); // don't block Node.js exit
  }

  // --------------------------------------------------------------------------
  // Key persistence
  // --------------------------------------------------------------------------

  private async _loadOrCreateKey(): Promise<{
    nodeId: string;
    privateKey: Uint8Array;
    publicKeyHex: string;
  }> {
    const dir     = resolve(this.cfg.identityDir);
    const keyFile = join(dir, 'key.json');

    try {
      if (existsSync(keyFile)) {
        const stored = JSON.parse(readFileSync(keyFile, 'utf-8')) as PersistedKey;
        return {
          nodeId:      stored.nodeId,
          privateKey:  new Uint8Array(Buffer.from(stored.privateKey, 'hex')),
          publicKeyHex: stored.publicKey,
        };
      }
    } catch {
      // Fall through to generate new key
    }

    // Generate new keypair
    const privateKey  = ed.utils.randomPrivateKey();
    const publicKey   = ed.getPublicKey(privateKey);
    const publicKeyHex = Buffer.from(publicKey).toString('hex');
    const nodeId = this.cfg.nodeId ||
      `node-${createHash('sha256').update(publicKey).digest('hex').slice(0, 12)}`;

    try {
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
      }
      const persisted: PersistedKey = {
        nodeId,
        privateKey:  Buffer.from(privateKey).toString('hex'),
        publicKey:   publicKeyHex,
        createdAt:   new Date().toISOString(),
      };
      writeFileSync(keyFile, JSON.stringify(persisted, null, 2), { mode: 0o600 });
    } catch {
      // Non-fatal — ephemeral key for this session
    }

    return { nodeId, privateKey, publicKeyHex };
  }

  // --------------------------------------------------------------------------
  // Helpers
  // --------------------------------------------------------------------------

  private _require(): void {
    if (!this._initialized || !this.coordinator) {
      throw new Error('FederationHub is not initialized. Call FederationHub.create() first.');
    }
  }

  private _nodeToInfo(node: {
    nodeId: string;
    endpoint: string;
    trustLevel: TrustLevel;
    trustScore: number;
    state: string;
    capabilities?: { agentTypes?: readonly string[] | string[] };
    lastSeen?: Date;
  }): FederationPeerInfo {
    return {
      nodeId:        node.nodeId,
      endpoint:      node.endpoint,
      trustLevel:    node.trustLevel as number,
      trustLevelName: getTrustLevelLabel(node.trustLevel),
      trustScore:    node.trustScore,
      state:         node.state as 'ACTIVE' | 'SUSPENDED' | 'EVICTED',
      lastSeenAt:    node.lastSeen?.toISOString(),
      capabilities:  node.capabilities?.agentTypes
        ? [...node.capabilities.agentTypes]
        : undefined,
    };
  }
}
