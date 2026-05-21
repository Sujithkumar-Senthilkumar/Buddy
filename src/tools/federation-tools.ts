/**
 * Buddy MCP Tools — Federation Tools (Phase 13)
 *
 * Tool group 11: real WebSocket peer-to-peer federation via FederationHub.
 *
 * Uses @claude-flow/plugin-agent-federation services (FederationCoordinator,
 * TrustEvaluator, PIIPipelineService, AuditService …) wired with a real
 * BuddyWsTransport. Replaces the Phase 2 file-based stubs.
 *
 * Hub lifecycle:
 *   federation/init  → creates + boots the singleton FederationHub
 *   federation/join  → connects to a remote peer (ed25519 handshake)
 *   federation/send  → sends a task with PII stripping + budget enforcement
 *   federation/leave → disconnects a peer
 *
 * The hub is module-scoped so all tool calls share the same live instance.
 */

import { randomBytes as _randomBytes } from 'node:crypto';
import type { MCPTool } from '../mcp/types.js';
import { FederationHub } from '../federation/federation-hub.js';
import type { BuddyFederationConfig, BudgetOptions } from '../federation/types.js';

// ============================================================================
// Singleton hub
// ============================================================================

let _hub: FederationHub | null = null;

function getHub(): FederationHub {
  if (!_hub) {
    throw new Error(
      'Federation not initialized. Call federation/init first.',
    );
  }
  return _hub;
}

// ============================================================================
// Input helpers
// ============================================================================

function assertString(value: unknown, field: string, max = 512): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > max)        throw new Error(`${field} exceeds max length ${max}`);
  return value;
}

function optNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

// ============================================================================
// Tools
// ============================================================================

export const federationTools: MCPTool[] = [

  // --------------------------------------------------------------------------
  // federation/init
  // --------------------------------------------------------------------------
  {
    name: 'federation/init',
    description:
      'Initialize the federation hub on this Buddy node. ' +
      'Generates or loads an ed25519 keypair, starts the WebSocket listener (if port is given), ' +
      'and publishes this node\'s manifest so peers can discover it. ' +
      'Run once before any other federation commands.',
    inputSchema: {
      type: 'object',
      properties: {
        endpoint: {
          type: 'string',
          description: 'WebSocket URL advertised to peers (e.g. ws://192.168.1.10:7700)',
        },
        port: {
          type: 'number',
          minimum: 1,
          maximum: 65535,
          description: 'Port to listen on for inbound peer connections. Omit for outbound-only mode.',
        },
        staticPeers: {
          type: 'array',
          items: { type: 'string' },
          description: 'Pre-known peer endpoints to connect on startup.',
        },
        complianceMode: {
          type: 'string',
          enum: ['none', 'hipaa', 'soc2', 'gdpr'],
          description: 'Audit log compliance mode. Default: none.',
        },
        defaultMaxHops: {
          type: 'number',
          minimum: 0,
          maximum: 64,
          description: 'Default max hop chain for federation/send. Default: 8.',
        },
      },
      required: ['endpoint'],
    },
    handler: async (input) => {
      if (_hub) {
        const status = _hub.getStatus();
        return { alreadyInitialized: true, nodeId: status.nodeId, endpoint: status.endpoint };
      }

      const inp = input as Record<string, unknown>;

      const config: BuddyFederationConfig = {
        endpoint:       assertString(inp.endpoint, 'endpoint', 256),
        port:           optNumber(inp.port),
        staticPeers:    Array.isArray(inp.staticPeers)
          ? (inp.staticPeers as string[]).map(p => assertString(p, 'staticPeer', 256))
          : [],
        complianceMode: (inp.complianceMode as BuddyFederationConfig['complianceMode']) ?? 'none',
        defaultMaxHops: optNumber(inp.defaultMaxHops) ?? 8,
      };

      _hub = await FederationHub.create(config);
      const status = _hub.getStatus();

      return {
        initialized:   true,
        nodeId:        status.nodeId,
        endpoint:      status.endpoint,
        listeningPort: status.listeningPort ?? null,
        complianceMode: status.complianceMode,
      };
    },
    category: 'federation',
    tags: ['federation', 'init'],
  },

  // --------------------------------------------------------------------------
  // federation/join
  // --------------------------------------------------------------------------
  {
    name: 'federation/join',
    description:
      'Connect to a remote Buddy node and perform an ed25519 identity handshake. ' +
      'Trust starts at UNTRUSTED and climbs automatically with successful interactions. ' +
      'Requires federation/init to have been called.',
    inputSchema: {
      type: 'object',
      properties: {
        endpoint: {
          type: 'string',
          description: 'WebSocket URL of the remote Buddy node (e.g. ws://teammate-ip:7700)',
        },
      },
      required: ['endpoint'],
    },
    handler: async (input) => {
      const inp      = input as Record<string, unknown>;
      const endpoint = assertString(inp.endpoint, 'endpoint', 256);

      const peer = await getHub().join(endpoint);

      return {
        joined:       true,
        nodeId:       peer.nodeId,
        endpoint:     peer.endpoint,
        trustLevel:   peer.trustLevelName,
        trustScore:   peer.trustScore,
        state:        peer.state,
      };
    },
    category: 'federation',
    tags: ['federation', 'join', 'peer'],
  },

  // --------------------------------------------------------------------------
  // federation/leave
  // --------------------------------------------------------------------------
  {
    name: 'federation/leave',
    description: 'Disconnect from a federation peer and remove them from the registry.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: 'Node ID of the peer to disconnect from' },
      },
      required: ['nodeId'],
    },
    handler: async (input) => {
      const inp    = input as Record<string, unknown>;
      const nodeId = assertString(inp.nodeId, 'nodeId', 128);

      await getHub().leave(nodeId);
      return { left: true, nodeId };
    },
    category: 'federation',
    tags: ['federation', 'leave', 'peer'],
  },

  // --------------------------------------------------------------------------
  // federation/peers
  // --------------------------------------------------------------------------
  {
    name: 'federation/peers',
    description:
      'List all known federation peers with their trust levels, state, and capabilities.',
    inputSchema: {
      type: 'object',
      properties: {
        state: {
          type: 'string',
          enum: ['ACTIVE', 'SUSPENDED', 'EVICTED'],
          description: 'Filter by peer state.',
        },
        minTrustLevel: {
          type: 'number',
          minimum: 0,
          maximum: 4,
          description: 'Filter peers at or above this trust level (0=UNTRUSTED … 4=PRIVILEGED).',
        },
      },
    },
    handler: async (input) => {
      const inp = input as Record<string, unknown>;
      let peers = getHub().getPeers();

      if (inp['state'])           peers = peers.filter(p => p.state === inp['state']);
      if (inp['minTrustLevel'] !== undefined) {
        const min = optNumber(inp['minTrustLevel']) ?? 0;
        peers = peers.filter(p => p.trustLevel >= min);
      }

      return {
        peers: peers.map(p => ({
          nodeId:         p.nodeId,
          endpoint:       p.endpoint,
          trustLevel:     p.trustLevel,
          trustLevelName: p.trustLevelName,
          trustScore:     Math.round(p.trustScore * 1000) / 1000,
          state:          p.state,
          capabilities:   p.capabilities,
          lastSeenAt:     p.lastSeenAt,
        })),
        total: peers.length,
      };
    },
    category: 'federation',
    tags: ['federation', 'peers', 'list'],
    cacheable: true,
    cacheTTL: 5_000,
  },

  // --------------------------------------------------------------------------
  // federation/send
  // --------------------------------------------------------------------------
  {
    name: 'federation/send',
    description:
      'Send a task to a remote Buddy node. ' +
      'PII is stripped before transmission. HMAC-signed message envelope. ' +
      'Budget limits (maxHops, maxTokens, maxUsd) prevent runaway delegation chains. ' +
      'Peer must be at trust level ATTESTED (2) or higher to receive tasks.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId:      { type: 'string', description: 'Target peer node ID' },
        task:        { type: 'string', maxLength: 8192, description: 'Task description to send' },
        maxHops:     { type: 'number', minimum: 0, maximum: 64,  description: 'Max hop chain length (default: hub default)' },
        maxTokens:   { type: 'number', minimum: 0,               description: 'Cumulative token cap across all hops' },
        maxUsd:      { type: 'number', minimum: 0,               description: 'Cumulative USD cap across all hops' },
        hopCount:    { type: 'number', minimum: 0, maximum: 64,  description: 'Current hop depth when re-forwarding (default 0)' },
        spentTokens: { type: 'number', minimum: 0,               description: 'Tokens already spent in prior legs' },
        spentUsd:    { type: 'number', minimum: 0,               description: 'USD already spent in prior legs' },
      },
      required: ['nodeId', 'task'],
    },
    handler: async (input) => {
      const inp    = input as Record<string, unknown>;
      const nodeId = assertString(inp.nodeId, 'nodeId', 128);
      const task   = assertString(inp.task,   'task',   8192);

      const budget: BudgetOptions = {
        maxHops:     optNumber(inp.maxHops),
        maxTokens:   optNumber(inp.maxTokens),
        maxUsd:      optNumber(inp.maxUsd),
        hopCount:    optNumber(inp.hopCount),
        spentTokens: optNumber(inp.spentTokens),
        spentUsd:    optNumber(inp.spentUsd),
      };

      const result = await getHub().sendTask(nodeId, task, budget);

      return {
        success:      result.success,
        envelopeId:   result.envelopeId,
        mode:         result.mode,
        targetNodeId: nodeId,
        error:        result.error ?? null,
        latencyMs:    result.latencyMs ?? null,
      };
    },
    category: 'federation',
    tags: ['federation', 'send', 'task'],
  },

  // --------------------------------------------------------------------------
  // federation/status
  // --------------------------------------------------------------------------
  {
    name: 'federation/status',
    description:
      'Get the federation hub status — node identity, connected peers, active sessions, and health.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    handler: async () => {
      if (!_hub) {
        return { initialized: false, note: 'Call federation/init to start the federation hub.' };
      }

      const s = _hub.getStatus();
      return {
        initialized:    s.initialized,
        healthy:        s.healthy,
        nodeId:         s.nodeId,
        endpoint:       s.endpoint,
        listeningPort:  s.listeningPort ?? null,
        complianceMode: s.complianceMode,
        peers: {
          total:     s.peers.length,
          active:    s.peers.filter(p => p.state === 'ACTIVE').length,
          suspended: s.peers.filter(p => p.state === 'SUSPENDED').length,
          evicted:   s.peers.filter(p => p.state === 'EVICTED').length,
        },
        activeSessions: s.activeSessions,
      };
    },
    category: 'federation',
    tags: ['federation', 'status'],
    cacheable: true,
    cacheTTL: 3_000,
  },

  // --------------------------------------------------------------------------
  // federation/audit
  // --------------------------------------------------------------------------
  {
    name: 'federation/audit',
    description:
      'Query the federation audit log. Logs every event: peer discovery, handshakes, ' +
      'message sends/rejects, PII detections, trust changes, and threat events. ' +
      'Supports HIPAA/SOC2/GDPR compliance filtering.',
    inputSchema: {
      type: 'object',
      properties: {
        eventType: {
          type: 'string',
          description: 'Filter by event type (e.g. message_sent, threat_detected, trust_level_changed)',
        },
        severity: {
          type: 'string',
          enum: ['info', 'warn', 'error', 'critical'],
          description: 'Filter by severity level',
        },
        since: {
          type: 'string',
          description: 'ISO timestamp — return events after this time',
        },
        limit: {
          type: 'number',
          minimum: 1,
          maximum: 500,
          description: 'Max entries to return (default 100)',
        },
      },
    },
    handler: async (input) => {
      const inp     = input as Record<string, unknown>;
      const entries = getHub().getAuditLog({
        eventType: inp.eventType as string | undefined,
        severity:  inp.severity  as string | undefined,
        since:     inp.since     as string | undefined,
        limit:     optNumber(inp.limit) ?? 100,
      });

      return { entries, total: entries.length };
    },
    category: 'federation',
    tags: ['federation', 'audit', 'compliance'],
  },

  // --------------------------------------------------------------------------
  // federation/trust
  // --------------------------------------------------------------------------
  {
    name: 'federation/trust',
    description:
      'View trust score details for a specific peer — score, level, capabilities at this level, and peer state.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: 'Peer node ID to inspect' },
      },
      required: ['nodeId'],
    },
    handler: async (input) => {
      const inp    = input as Record<string, unknown>;
      const nodeId = assertString(inp.nodeId, 'nodeId', 128);

      const peer = getHub().getPeers().find(p => p.nodeId === nodeId);
      if (!peer) throw new Error(`Peer not found: ${nodeId}`);

      const capMap: Record<string, string[]> = {
        UNTRUSTED:  ['discovery'],
        VERIFIED:   ['discovery', 'status', 'ping'],
        ATTESTED:   ['discovery', 'status', 'ping', 'send', 'receive', 'query-redacted'],
        TRUSTED:    ['discovery', 'status', 'ping', 'send', 'receive', 'query-redacted', 'share-context', 'collaborative-task'],
        PRIVILEGED: ['discovery', 'status', 'ping', 'send', 'receive', 'query-redacted', 'share-context', 'collaborative-task', 'full-memory', 'remote-spawn'],
      };

      return {
        nodeId:         peer.nodeId,
        endpoint:       peer.endpoint,
        state:          peer.state,
        trustLevel:     peer.trustLevel,
        trustLevelName: peer.trustLevelName,
        trustScore:     Math.round(peer.trustScore * 10000) / 10000,
        capabilities:   capMap[peer.trustLevelName] ?? [],
        lastSeenAt:     peer.lastSeenAt ?? null,
        formula: '0.4×successRate + 0.2×uptime + 0.2×(1-threatPenalty) + 0.2×integrity',
      };
    },
    category: 'federation',
    tags: ['federation', 'trust'],
  },

  // --------------------------------------------------------------------------
  // federation/broadcast
  // --------------------------------------------------------------------------
  {
    name: 'federation/broadcast',
    description:
      'Broadcast a message to all ACTIVE federation peers. ' +
      'PII is stripped before transmission. Sends in parallel, tolerates partial failures.',
    inputSchema: {
      type: 'object',
      properties: {
        payload: { type: 'object', description: 'Message payload to broadcast' },
      },
      required: ['payload'],
    },
    handler: async (input) => {
      const inp     = input as Record<string, unknown>;
      const payload = inp.payload as Record<string, unknown>;

      await getHub().broadcast(payload);

      const active = getHub().getPeers().filter(p => p.state === 'ACTIVE');
      return {
        broadcast: true,
        sentTo:    active.length,
        peerIds:   active.map(p => p.nodeId),
        sentAt:    new Date().toISOString(),
      };
    },
    category: 'federation',
    tags: ['federation', 'broadcast'],
  },

  // --------------------------------------------------------------------------
  // federation/spawn-ephemeral
  // --------------------------------------------------------------------------
  {
    name: 'federation/spawn-ephemeral',
    description:
      'Spawn an ephemeral agent on a remote Buddy node. ' +
      'Requires PRIVILEGED trust level (4) on that peer.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId:    { type: 'string', description: 'Target peer node ID' },
        agentType: {
          type: 'string',
          enum: ['coder','tester','reviewer','architect','security','devops','researcher','docs','frontend','backend'],
          description: 'Type of agent to spawn on the remote node',
        },
      },
      required: ['nodeId', 'agentType'],
    },
    handler: async (input) => {
      const inp       = input as Record<string, unknown>;
      const nodeId    = assertString(inp.nodeId,    'nodeId',    128);
      const agentType = assertString(inp.agentType, 'agentType',  64);

      const envelopeId = await getHub().spawnRemoteAgent(nodeId, agentType);

      return {
        spawned:    true,
        nodeId,
        agentType,
        envelopeId,
        spawnedAt:  new Date().toISOString(),
      };
    },
    category: 'federation',
    tags: ['federation', 'ephemeral', 'spawn'],
  },
];

// ============================================================================
// Hub lifecycle helpers (used by tests and MCP server teardown)
// ============================================================================

/** Reset the singleton hub. Call this in tests between runs. */
export function resetFederationHub(): void {
  _hub = null;
}

/** Get the live hub instance (null if not initialized). */
export function getFederationHub(): FederationHub | null {
  return _hub;
}
