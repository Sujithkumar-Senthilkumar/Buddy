/**
 * Buddy Intelligence — Persistent SONA State (Phase 8)
 *
 * Saves SONA's runtime state (patterns, reasoning chains, learn-cycle
 * counters, MoE expert stats) to disk so learning survives restarts.
 *
 * Storage: .buddy/intelligence/sona-state.json
 *
 * Equivalent to Ruflo's agentdb_consolidate — the CONSOLIDATE step
 * that prevents catastrophic forgetting by periodically checkpointing.
 *
 * Called by SONAManager:
 *   - After every learning cycle (endTrajectory on 'success')
 *   - On forceLearn()
 *   - On explicit save()
 *
 * Thread-safety: single-process writes are synchronous writes (atomic rename
 * pattern) to avoid partial-write corruption.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { dirname } from 'node:path';
import type {
  SONAState,
  SerializedPattern,
  SerializedReasoningChain,
  Pattern,
  ReasoningChain,
} from './types.js';
import { getBuddyDir } from '../utils/workspace-root.js';

const STATE_VERSION = '1.0.0';

// ============================================================================
// PersistentSONAState
// ============================================================================

export class PersistentSONAState {
  private readonly statePath: string;

  constructor(statePath?: string) {
    this.statePath = statePath ?? getBuddyDir('intelligence/sona-state.json');
  }

  // --------------------------------------------------------------------------
  // save
  // --------------------------------------------------------------------------

  save(state: SONAState): void {
    ensureDir(this.statePath);

    const json = JSON.stringify(state, null, 2);
    const tmp  = `${this.statePath}.tmp`;

    // Write to temp file then rename — atomic on POSIX and close-enough on Windows
    writeFileSync(tmp, json, 'utf-8');
    try {
      renameSync(tmp, this.statePath);
    } catch {
      // Windows fallback: overwrite directly
      writeFileSync(this.statePath, json, 'utf-8');
    }
  }

  // --------------------------------------------------------------------------
  // load
  // --------------------------------------------------------------------------

  load(): SONAState | null {
    if (!existsSync(this.statePath)) return null;
    try {
      const raw = readFileSync(this.statePath, 'utf-8');
      const parsed = JSON.parse(raw) as SONAState;
      // Migrate older state files that might be missing fields
      return migrate(parsed);
    } catch {
      return null;
    }
  }

  // --------------------------------------------------------------------------
  // clear
  // --------------------------------------------------------------------------

  clear(): void {
    if (existsSync(this.statePath)) {
      writeFileSync(this.statePath, JSON.stringify(emptyState(), null, 2), 'utf-8');
    }
  }

  exists(): boolean {
    return existsSync(this.statePath);
  }
}

// ============================================================================
// Serialisation helpers
// ============================================================================

/** Convert live Pattern → SerializedPattern (Date → ISO string). */
export function serializePattern(p: Pattern): SerializedPattern {
  return {
    ...p,
    createdAt: p.createdAt.toISOString(),
    lastUsed:  p.lastUsed.toISOString(),
  };
}

/** Convert SerializedPattern → live Pattern (ISO string → Date). */
export function deserializePattern(s: SerializedPattern): Pattern {
  return {
    ...s,
    createdAt: new Date(s.createdAt),
    lastUsed:  new Date(s.lastUsed),
  };
}

/** Convert live ReasoningChain → SerializedReasoningChain. */
export function serializeChain(c: ReasoningChain): SerializedReasoningChain {
  return {
    ...c,
    createdAt: c.createdAt.toISOString(),
    lastUsed:  c.lastUsed.toISOString(),
  };
}

/** Convert SerializedReasoningChain → live ReasoningChain. */
export function deserializeChain(s: SerializedReasoningChain): ReasoningChain {
  return {
    ...s,
    createdAt: new Date(s.createdAt),
    lastUsed:  new Date(s.lastUsed),
  };
}

// ============================================================================
// Helpers
// ============================================================================

function ensureDir(filePath: string): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function emptyState(): SONAState {
  return {
    version:          STATE_VERSION,
    enabled:          true,
    learnCycles:      0,
    loraAdaptations:  0,
    patterns:         [],
    reasoningChains:  [],
    updatedAt:        new Date().toISOString(),
  };
}

/** Ensure any missing fields from older versions are populated. */
function migrate(state: Partial<SONAState>): SONAState {
  return {
    version:          state.version          ?? STATE_VERSION,
    enabled:          state.enabled          ?? true,
    learnCycles:      state.learnCycles      ?? 0,
    loraAdaptations:  state.loraAdaptations  ?? 0,
    patterns:         state.patterns         ?? [],
    reasoningChains:  state.reasoningChains  ?? [],
    updatedAt:        state.updatedAt        ?? new Date().toISOString(),
  };
}

// ============================================================================
// Factory
// ============================================================================

export function createPersistentSONAState(path?: string): PersistentSONAState {
  return new PersistentSONAState(path);
}
