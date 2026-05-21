/**
 * Buddy Federation — Public Exports (Phase 13)
 */

export { FederationHub } from './federation-hub.js';
export { BuddyWsTransport } from './transport.js';

export type {
  BuddyFederationConfig,
  FederationPeerInfo,
  FederationStatus,
  BudgetOptions,
  SendTaskResult,
  AuditEntry,
  AuditQueryOptions,
  AgentWireMessage,
} from './types.js';

export {
  TrustLevel,
  FederationNodeState,
  getTrustLevelLabel,
  isOperationAllowed,
  CAPABILITY_GATES,
} from './types.js';
