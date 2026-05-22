/**
 * Buddy SPARC Orchestrator
 *
 * Drives any user task through the 5-phase SPARC methodology:
 *   1. Specification  — researcher agent
 *   2. Pseudocode     — architect agent
 *   3. Architecture   — architect agent
 *   4. Refinement     — coder + tester + security (parallel)
 *   5. Completion     — reviewer agent
 *
 * Each phase:
 *   - Reads prior phase artifacts from HybridBackend (shared namespace)
 *   - Runs the assigned agent(s) via AgentManager
 *   - Writes its artifact back to HybridBackend
 *   - Evaluates a gate check before advancing
 *
 * Mirrors Ruflo's SPARC orchestrator agent (sparc-orchestrator.md) but
 * implemented as a real TypeScript module that directly calls AgentManager
 * and HybridBackend rather than relying on MCP round-trips.
 *
 * Usage (from chat-participant.ts):
 *   const sparc = createSparcOrchestrator();
 *   for await (const event of sparc.run(task, namespace)) {
 *     // stream each event to the VS Code chat panel
 *   }
 */

import { randomBytes } from 'node:crypto';
import { getAgentManager } from '../agents/index.js';
import { getHybridBackend, generateMemoryId } from '../memory/index.js';

// ============================================================================
// Types
// ============================================================================

export type SparcPhaseNumber = 1 | 2 | 3 | 4 | 5;

export const SPARC_PHASE_NAMES: Record<SparcPhaseNumber, string> = {
  1: 'Specification',
  2: 'Pseudocode',
  3: 'Architecture',
  4: 'Refinement',
  5: 'Completion',
};

/** Agents assigned to each phase. Phase 4 runs all three in parallel. */
const SPARC_PHASE_AGENTS: Record<SparcPhaseNumber, import('../agents/types.js').AgentType[]> = {
  1: ['researcher'],
  2: ['architect'],
  3: ['architect'],
  4: ['coder', 'tester', 'security'],
  5: ['reviewer'],
};

/** Gate check criteria per phase (minimum requirement on artifact content). */
const GATE_MIN_WORDS: Record<SparcPhaseNumber, number> = {
  1: 30,  // spec must describe requirements properly
  2: 20,  // pseudocode must have some algorithm content
  3: 20,  // architecture must have module/API content
  4: 20,  // at least one agent must produce code/test output
  5: 10,  // reviewer must produce a completion note
};

export interface SparcState {
  feature:    string;
  namespace:  string;
  phase:      SparcPhaseNumber;
  gatesPassed: SparcPhaseNumber[];
  artifacts:  Partial<Record<SparcPhaseNumber, string>>;
  startedAt:  Date;
}

export type SparcEventType =
  | 'phase-start'
  | 'phase-progress'
  | 'phase-result'
  | 'gate-pass'
  | 'gate-fail'
  | 'complete'
  | 'error';

export interface SparcEvent {
  type:      SparcEventType;
  phase?:    SparcPhaseNumber;
  phaseName?: string;
  agents?:   string[];
  message:   string;
  artifact?: string;
}

// ============================================================================
// Gate Check
// ============================================================================

function gateCheck(phase: SparcPhaseNumber, artifact: string): { passed: boolean; reason: string } {
  const wordCount = artifact.trim().split(/\s+/).length;
  const minWords  = GATE_MIN_WORDS[phase];

  if (wordCount < minWords) {
    return {
      passed: false,
      reason: `Phase ${phase} artifact too short (${wordCount} words, need ≥ ${minWords}). Agent may have returned an empty or stub response.`,
    };
  }
  return { passed: true, reason: `${wordCount} words — gate passed.` };
}

// ============================================================================
// SparcOrchestrator
// ============================================================================

export class SparcOrchestrator {
  /**
   * Run the full SPARC pipeline for the given task.
   * Yields SparcEvent objects so the caller can stream progress to the UI.
   */
  async *run(
    task:      string,
    namespace: string,
  ): AsyncGenerator<SparcEvent> {

    const agentManager = getAgentManager();
    const backend      = getHybridBackend();
    await backend.initialize();

    const state: SparcState = {
      feature:     task,
      namespace,
      phase:       1,
      gatesPassed: [],
      artifacts:   {},
      startedAt:   new Date(),
    };

    // Persist initial SPARC state to memory
    await backend.store({
      id:        generateMemoryId(),
      content:   JSON.stringify({ phase: 1, feature: task, startedAt: state.startedAt }),
      type:      'context',
      namespace: `${namespace}-sparc-state`,
      agentId:   'orchestrator',
      metadata:  { sparc: true },
      timestamp: new Date(),
      tier:      'working',
    });

    for (let p = 1; p <= 5; p++) {
      const phase    = p as SparcPhaseNumber;
      const phaseName = SPARC_PHASE_NAMES[phase];
      const agents   = SPARC_PHASE_AGENTS[phase];

      yield {
        type:      'phase-start',
        phase,
        phaseName,
        agents,
        message:   `**Phase ${phase} — ${phaseName}** · Agents: ${agents.join(', ')}`,
      };

      // Build the task description for this phase, injecting prior artifacts.
      // Cap each prior artifact at 3 000 chars so the combined prior context
      // never exceeds ~15 KB regardless of how verbose Phase 4 was.
      const ARTIFACT_CAP = 3_000;
      const priorContext = Object.entries(state.artifacts)
        .map(([phaseNum, artifact]) => {
          const truncated = artifact.length > ARTIFACT_CAP
            ? artifact.slice(0, ARTIFACT_CAP) + `\n…[truncated — full artifact in memory namespace ${namespace}-sparc-phase-${phaseNum}]`
            : artifact;
          return `[Phase ${phaseNum} — ${SPARC_PHASE_NAMES[Number(phaseNum) as SparcPhaseNumber]}]\n${truncated}`;
        })
        .join('\n\n---\n\n');

      const phaseTask = buildPhaseTask(phase, task, priorContext);

      yield {
        type:    'phase-progress',
        phase,
        message: `Running ${agents.join(' + ')} agent${agents.length > 1 ? 's' : ''} in ${agents.length > 1 ? 'parallel' : 'sequence'}...`,
      };

      // Run agents — parallel for Phase 4, sequential for all others
      let phaseArtifact = '';
      try {
        if (agents.length > 1) {
          // Phase 4: parallel
          const results = await Promise.all(
            agents.map(agentType =>
              runAgent(agentManager, agentType, phaseTask, namespace),
            ),
          );
          phaseArtifact = results
            .map((r, i) => `### ${agents[i]} Output\n\n${r}`)
            .join('\n\n---\n\n');
        } else {
          phaseArtifact = await runAgent(agentManager, agents[0], phaseTask, namespace);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        yield { type: 'error', phase, message: `Phase ${phase} agent error: ${msg}` };
        return;
      }

      // Store artifact in HybridBackend
      await backend.store({
        id:        generateMemoryId(),
        content:   phaseArtifact,
        type:      'result',
        namespace: `${namespace}-sparc-phase-${phase}`,
        agentId:   'orchestrator',
        metadata:  { phase, phaseName, feature: task },
        timestamp: new Date(),
        tier:      'episodic',
      });

      state.artifacts[phase] = phaseArtifact;

      yield {
        type:     'phase-result',
        phase,
        phaseName,
        artifact: phaseArtifact,
        message:  `Phase ${phase} artifact produced.`,
      };

      // Gate check
      const gate = gateCheck(phase, phaseArtifact);

      // Record gate result in memory
      await backend.store({
        id:        generateMemoryId(),
        content:   JSON.stringify({ phase, passed: gate.passed, reason: gate.reason }),
        type:      'decision',
        namespace: `${namespace}-sparc-gates`,
        agentId:   'orchestrator',
        metadata:  { sparc: true, gate: true, phase },
        timestamp: new Date(),
        tier:      'episodic',
      });

      if (!gate.passed) {
        yield {
          type:    'gate-fail',
          phase,
          phaseName,
          message: `Gate ${phase} **failed** — ${gate.reason}\n\nImproving and retrying phase...`,
        };

        // Retry once with an explicit "improve" instruction
        const retryTask = `${phaseTask}\n\nIMPORTANT: The previous output was insufficient. Provide a detailed, complete response with at least ${GATE_MIN_WORDS[phase]} words.`;
        try {
          phaseArtifact = await runAgent(agentManager, agents[0], retryTask, namespace);
          state.artifacts[phase] = phaseArtifact;

          const retryGate = gateCheck(phase, phaseArtifact);
          if (!retryGate.passed) {
            yield {
              type:    'gate-fail',
              phase,
              message: `Gate ${phase} failed after retry — ${retryGate.reason}. Continuing with available output.`,
            };
          } else {
            yield { type: 'gate-pass', phase, phaseName, message: `Gate ${phase} passed on retry.` };
            state.gatesPassed.push(phase);
          }
        } catch {
          yield { type: 'gate-fail', phase, message: `Gate ${phase} retry error. Continuing.` };
        }
      } else {
        state.gatesPassed.push(phase);
        yield {
          type:     'gate-pass',
          phase,
          phaseName,
          message:  `Gate ${phase} — ${phaseName} **passed** ✓  (${gate.reason})`,
        };
      }

      state.phase = Math.min(5, phase + 1) as SparcPhaseNumber;
    }

    // Final completion store
    const summary = buildCompletionSummary(state);
    await backend.store({
      id:        generateMemoryId(),
      content:   summary,
      type:      'result',
      namespace,
      agentId:   'orchestrator',
      metadata:  { sparc: true, completed: true, feature: task },
      timestamp: new Date(),
      tier:      'semantic',
    });

    yield {
      type:    'complete',
      message: `## SPARC Complete\n\n${summary}`,
    };
  }
}

// ============================================================================
// Helpers
// ============================================================================

async function runAgent(
  agentManager: import('../agents/agent-manager.js').AgentManager,
  agentType:    import('../agents/types.js').AgentType,
  task:         string,
  namespace:    string,
): Promise<string> {
  // Spawn (or reuse) an idle agent of the required type
  const state  = await agentManager.spawn(agentType, undefined, { namespace });
  const result = await agentManager.assignTask(state.id, task, namespace);
  // Keep the agent in "done" state for 45 s so the dashboard (5 s poll) can
  // display it, then clean up. Fire-and-forget — do NOT await.
  setTimeout(() => { agentManager.terminate(state.id).catch(() => {}); }, 45_000);
  return result.result ?? '';
}

/**
 * Build the specific task prompt for each SPARC phase,
 * injecting prior artifacts as context.
 */
function buildPhaseTask(
  phase:        SparcPhaseNumber,
  originalTask: string,
  priorContext: string,
): string {
  const contextBlock = priorContext
    ? `\n\n---\n## Prior Phase Artifacts\n\n${priorContext}\n---\n\n`
    : '';

  const phaseInstructions: Record<SparcPhaseNumber, string> = {
    1: `You are in SPARC Phase 1 — Specification.

Task: ${originalTask}
${contextBlock}
Produce a Specification Document with:
- Functional requirements (at least 3)
- Acceptance criteria (at least 3 concrete, testable conditions)
- Non-functional constraints (performance, security, compatibility)
- Edge cases and error scenarios
- Out-of-scope items`,

    2: `You are in SPARC Phase 2 — Pseudocode.

Task: ${originalTask}
${contextBlock}
Based on the specification above, produce language-agnostic pseudocode covering:
- Core algorithm logic
- Data structures and state
- Control flow including error paths
- Annotated algorithmic complexity (Big-O where relevant)`,

    3: `You are in SPARC Phase 3 — Architecture.

Task: ${originalTask}
${contextBlock}
Design the system architecture:
- Module/component breakdown with clear boundaries
- API contracts (endpoints, request/response shapes, error codes)
- Data model design
- Key architectural decisions as ADRs (Architecture Decision Records)
- Dependency direction rules (no circular dependencies)`,

    4: `You are in SPARC Phase 4 — Refinement.

Task: ${originalTask}
${contextBlock}
Implement the full solution based on the specification, pseudocode, and architecture above:
- Write complete, production-quality code
- Write unit and integration tests
- Perform a security review against OWASP Top 10
- Address all acceptance criteria from the specification`,

    5: `You are in SPARC Phase 5 — Completion.

Task: ${originalTask}
${contextBlock}
Perform final validation and produce a Completion Report:
- Verify every acceptance criterion from Phase 1 is satisfied
- List all tests and their pass/fail status
- Generate API documentation and usage examples
- Deployment prerequisites checklist
- Traceability matrix: acceptance criterion → implementation → test`,
  };

  return phaseInstructions[phase];
}

function buildCompletionSummary(state: SparcState): string {
  const duration = Math.round((Date.now() - state.startedAt.getTime()) / 1000);
  const gateStatus = ([1, 2, 3, 4, 5] as SparcPhaseNumber[]).map(p => {
    const passed = state.gatesPassed.includes(p);
    return `| ${p} | ${SPARC_PHASE_NAMES[p]} | ${passed ? 'PASSED ✓' : 'SKIPPED'} |`;
  }).join('\n');

  return `### SPARC Summary — ${state.feature.slice(0, 80)}

**Duration:** ${duration}s  
**Gates passed:** ${state.gatesPassed.length}/5  
**Namespace:** \`${state.namespace}\`

| Phase | Name | Gate |
|---|---|---|
${gateStatus}

All artifacts stored in HybridBackend under namespace \`${state.namespace}\`.  
Use \`@buddy /memory ${state.feature.split(' ').slice(0, 3).join(' ')}\` to retrieve them.`;
}

// ============================================================================
// Singleton
// ============================================================================

let _instance: SparcOrchestrator | null = null;

export function getSparcOrchestrator(): SparcOrchestrator {
  if (!_instance) _instance = new SparcOrchestrator();
  return _instance;
}

export function createSparcOrchestrator(): SparcOrchestrator {
  return new SparcOrchestrator();
}
