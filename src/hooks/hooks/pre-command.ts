/**
 * Buddy Hooks — Pre-Command Hook (Phase 9)
 *
 * Fires BEFORE a terminal command or VS Code command runs.
 *
 * What it does:
 *   1. Safety check — flag high-risk commands (rm -rf, sudo, etc.)
 *   2. Load relevant memory context for the command
 *   3. Check if the command needs agent assistance (route hint)
 *
 * Returns additionalContext with warnings and routing suggestions.
 * Never blocks execution — best-effort enrichment only.
 */

import type { Hook, HookContext, HookResult } from '../types.js';

// High-risk command patterns — warn but do NOT block
const HIGH_RISK_PATTERNS = [
  { pattern: /rm\s+-rf/i,                label: 'recursive delete' },
  { pattern: /sudo\s+/i,                 label: 'elevated privileges' },
  { pattern: /chmod\s+777/i,             label: 'world-writable permissions' },
  { pattern: /:\s*>\s*\//i,              label: 'file truncation to root' },
  { pattern: /dd\s+if=/i,               label: 'disk write (dd)' },
  { pattern: /mkfs/i,                    label: 'filesystem format' },
  { pattern: /DROP\s+TABLE/i,            label: 'database DROP TABLE' },
  { pattern: /TRUNCATE\s+TABLE/i,        label: 'database TRUNCATE' },
  { pattern: /git\s+push\s+--force/i,   label: 'force git push' },
  { pattern: /git\s+reset\s+--hard/i,   label: 'hard git reset' },
  { pattern: /npm\s+publish/i,           label: 'package publish' },
  { pattern: /curl.*\|\s*(ba)?sh/i,      label: 'pipe curl to shell (supply chain risk)' },
];

// Agent-assistance keywords — suggest routing to a specialist
const AGENT_HINTS: Array<{ pattern: RegExp; agentType: string; reason: string }> = [
  { pattern: /docker|kubectl|helm|k8s/i, agentType: 'devops',     reason: 'infrastructure command' },
  { pattern: /test|jest|vitest|mocha/i,  agentType: 'tester',     reason: 'test execution' },
  { pattern: /eslint|prettier|lint/i,    agentType: 'reviewer',   reason: 'code quality' },
  { pattern: /security|nmap|audit/i,     agentType: 'security',   reason: 'security tooling' },
  { pattern: /git\s+log|blame|bisect/i,  agentType: 'researcher', reason: 'git archaeology' },
];

// ============================================================================
// Factory
// ============================================================================

export function createPreCommandHook(): Hook {
  return {
    id: 'builtin:pre-command',
    event: 'pre-command',
    name: 'Pre-Command',
    description:
      'Runs before a terminal/VS Code command. Flags high-risk patterns, ' +
      'loads relevant memory context, and hints at agent routing.',
    enabled: true,
    priority: 10,
    tags: ['builtin', 'safety', 'memory'],

    handler: async (context: HookContext): Promise<HookResult> => {
      const start = Date.now();
      const additionalContext: Record<string, unknown> = {};
      const warnings: string[] = [];

      try {
        const command = context.command ?? '';

        // ── 1. Safety check ──────────────────────────────────────────────────
        const risks = HIGH_RISK_PATTERNS
          .filter(r => r.pattern.test(command))
          .map(r => r.label);

        if (risks.length > 0) {
          warnings.push(`⚠️  High-risk command detected: ${risks.join(', ')}`);
          additionalContext['highRisk'] = true;
          additionalContext['riskLabels'] = risks;
        }

        // ── 2. Load relevant memory context ──────────────────────────────────
        if (command.trim().length > 0) {
          try {
            const { getHybridBackend } = await import('../../memory/index.js');
            const memory = getHybridBackend();
            await memory.initialize();

            const results = await memory.hybridSearch(
              `command ${command.slice(0, 100)}`,
              { k: 2, minSimilarity: 0.65 },
            );

            if (results.length > 0) {
              additionalContext['relevantMemories'] = results.map(r => ({
                content: r.content,
                type: r.type,
                similarity: r.similarity,
              }));
            }
          } catch {
            // Memory unavailable — non-fatal
          }
        }

        // ── 3. Agent routing hint ─────────────────────────────────────────────
        const agentHint = AGENT_HINTS.find(h => h.pattern.test(command));
        if (agentHint) {
          additionalContext['agentRoutingHint'] = {
            agentType: agentHint.agentType,
            reason: agentHint.reason,
          };
        }

        return {
          hookId: 'builtin:pre-command',
          success: true,
          output: { command: command.slice(0, 200), warnings, risks },
          additionalContext,
          duration: Date.now() - start,
        };
      } catch (err) {
        return {
          hookId: 'builtin:pre-command',
          success: false,
          error: err instanceof Error ? err.message : String(err),
          duration: Date.now() - start,
        };
      }
    },
  };
}
