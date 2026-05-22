/**
 * Buddy Intelligence — Public API (Phase 8)
 *
 * Single import point for all Phase 8 consumers:
 *   src/tools/sona-tools.ts   — MCP sona/* tools
 *   src/agents/agent-runner.ts — trajectory wrapping
 */

// Singleton accessor (primary entry point)
export { getSonaManager, resetSonaManager, createSonaManager } from './sona-manager.js';
export { SONAManager } from './sona-manager.js';

// SPARC Orchestrator (Phase 8 extension — drives SPARC methodology)
export {
  SparcOrchestrator,
  getSparcOrchestrator,
  createSparcOrchestrator,
} from './sparc-orchestrator.js';
export type {
  SparcState,
  SparcEvent,
  SparcEventType,
  SparcPhaseNumber,
} from './sparc-orchestrator.js';

// Sub-components (for DI / testing)
export { TrajectoryTracker, createTrajectoryTracker } from './trajectory-tracker.js';
export { PatternLearner,    createPatternLearner }    from './pattern-learner.js';
export { MoERouter,         createMoERouter }         from './moe-router.js';
export { ReasoningBank,     createReasoningBank }     from './reasoning-bank.js';
export {
  PersistentSONAState,
  createPersistentSONAState,
  serializePattern,
  deserializePattern,
  serializeChain,
  deserializeChain,
} from './persistent-sona.js';

// Types
export type {
  AgentType,
  TrajectoryVerdict,
  TrajectoryStep,
  TrajectoryMetrics,
  Trajectory,
  Pattern,
  PatternSearchResult,
  ReasoningChain,
  ModelTier,
  MoEExpert,
  MoERoute,
  SONAState,
  SONAStats,
  SerializedPattern,
  SerializedReasoningChain,
} from './types.js';
