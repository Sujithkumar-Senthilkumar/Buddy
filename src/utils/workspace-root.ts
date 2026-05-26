/**
 * Buddy — Workspace Root Utility
 *
 * Single source of truth for all .buddy/* paths.
 *
 * Problem this solves:
 *   Every .buddy/xxx path in the codebase used to be resolved against
 *   process.cwd(), which is unpredictable inside the VS Code extension host
 *   and is ALWAYS the same value regardless of which project is open.
 *   This meant all projects shared the same SQLite DB, vectors, swarm state, etc.
 *
 * Solution:
 *   extension.ts sets process.env.BUDDY_WORKSPACE_ROOT to the active
 *   workspace folder path at activate() time — before any tool or backend
 *   code runs. All .buddy/* paths in the whole codebase then call
 *   getBuddyDir() and get a workspace-scoped absolute path.
 *
 * Result:
 *   Project A  →  d:\work\project-a\.buddy\memory\buddy.db
 *   Project B  →  d:\work\project-b\.buddy\memory\buddy.db
 *   (completely isolated — switching projects switches the DB)
 *
 * Fallback (CLI / tests / no workspace open):
 *   process.cwd() — same behaviour as before, no regression.
 */

import { join, resolve } from 'node:path';

// ============================================================================
// Root resolver
// ============================================================================

/**
 * Returns the absolute path to the active workspace root.
 * Reads BUDDY_WORKSPACE_ROOT env var set by extension.ts at activate time.
 * Falls back to process.cwd() so CLI and test usage keeps working.
 */
export function getWorkspaceRoot(): string {
  return process.env['BUDDY_WORKSPACE_ROOT'] ?? process.cwd();
}

/**
 * Returns the absolute path to a subdirectory inside .buddy/ for the
 * current workspace.
 *
 * @example
 *   getBuddyDir('memory/buddy.db')  → '/workspaceRoot/.buddy/memory/buddy.db'
 *   getBuddyDir('swarm')            → '/workspaceRoot/.buddy/swarm'
 */
export function getBuddyDir(subpath: string): string {
  return resolve(join(getWorkspaceRoot(), '.buddy', subpath));
}
