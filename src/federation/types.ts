/**
 * Buddy Federation — Shared Types (Phase 13)
 *
 * Buddy-specific config and result types for the federation layer.
 * The underlying protocol types (TrustLevel, FederationNode, etc.)
 * come directly from @claude-flow/plugin-agent-federation.
 */

// ============================================================================
// Re-exports from the package (used throughout federation code)
// ============================================================================

export {
  TrustLevel,
  FederationNodeState,
  getTrustLevelLabel,
  isOperationAllowed,
  CAPABILITY_GATES,
} from '@claude-flow/plugin-agent-federation';

export type { FederationNode, FederationSession } from '@claude-flow/plugin-agent-federation';

// ============================================================================
// Buddy-Specific Config
// ============================================================================

export interface BuddyFederationConfig {
  /** Stable node identifier. Auto-generated from public key SHA-256 if omitted. */
  nodeId?: string;

  /** WebSocket URL advertised to peers: ws://host:port */
  endpoint: string;

  /** Port to listen on for inbound connections. Omit for outbound-only mode. */
  port?: number;

  /** Bind host for the inbound WebSocket server. Default: 0.0.0.0 */
  host?: string;

  /** Directory to persist the ed25519 keypair. Default: .buddy/federation */
  identityDir?: string;

  /** Pre-known peer WebSocket endpoints to connect on init. */
  staticPeers?: string[];

  /** Default max hop chain length for federation/send. Default: 8 */
  defaultMaxHops?: number;

  /** Default cumulative token cap across hops. Unbounded if omitted. */
  defaultMaxTokens?: number;

  /** Default cumulative USD cap across hops. Unbounded if omitted. */
  defaultMaxUsd?: number;

  /** Compliance audit mode for AuditService. Default: 'none' */
  complianceMode?: 'hipaa' | 'soc2' | 'gdpr' | 'none';

  /** Salt for PII hashing. Auto-derived from nodeId if omitted. */
  hashSalt?: string;
}

// ============================================================================
// Wire Message Format
// ============================================================================

/**
 * The AgentMessage format used on the wire by the routing service.
 * Matches what @claude-flow/plugin-agent-federation expects for
 * transport.send() / transport.onMessage().
 */
export interface AgentWireMessage {
  id: string;
  type: string;
  payload: unknown;
  metadata?: Record<string, unknown>;
}

// ============================================================================
// FederationHub Public Types
// ============================================================================

export interface FederationPeerInfo {
  nodeId: string;
  endpoint: string;
  trustLevel: number;         // 0–4 (TrustLevel enum value)
  trustLevelName: string;     // UNTRUSTED | VERIFIED | ATTESTED | TRUSTED | PRIVILEGED
  trustScore: number;         // 0–1
  state: 'ACTIVE' | 'SUSPENDED' | 'EVICTED';
  connectedAt?: string;       // ISO timestamp
  lastSeenAt?: string;        // ISO timestamp
  capabilities?: string[];
}

export interface FederationStatus {
  nodeId: string;
  endpoint: string;
  initialized: boolean;
  healthy: boolean;
  listeningPort?: number;
  peers: FederationPeerInfo[];
  activeSessions: number;
  complianceMode: string;
}

/** Budget options for federation/send — mirrors ADR-097 Phase 1. */
export interface BudgetOptions {
  /** Max hop chain length. Default: config.defaultMaxHops (8). 0 = no delegation. */
  maxHops?: number;
  /** Cumulative token cap across all hops. */
  maxTokens?: number;
  /** Cumulative USD cap across all hops. */
  maxUsd?: number;
  /** Current hop depth when re-forwarding. Default: 0 */
  hopCount?: number;
  /** Tokens already spent in prior legs. */
  spentTokens?: number;
  /** USD already spent in prior legs. */
  spentUsd?: number;
}

export interface SendTaskResult {
  success: boolean;
  envelopeId: string;
  mode: string;
  targetNodeIds: string[];
  error?: string;
  latencyMs?: number;
}

export interface AuditEntry {
  eventId: string;
  eventType: string;
  severity: string;
  nodeId?: string;
  targetNodeId?: string;
  sessionId?: string;
  timestamp: string;
  category?: string;
  latencyMs?: number;
  metadata?: Record<string, unknown>;
}

export interface AuditQueryOptions {
  complianceMode?: 'hipaa' | 'soc2' | 'gdpr';
  eventType?: string;
  severity?: string;
  since?: string;     // ISO timestamp
  limit?: number;
}
