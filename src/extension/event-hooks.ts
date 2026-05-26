/**
 * Buddy VS Code Extension — VS Code Event Hooks (Phase 14)
 *
 * Bridges VS Code workspace/window events to the Buddy hooks system
 * via MCP tool calls. This is the glue between VS Code and Phase 9
 * (hooks-daemon + workers).
 *
 * Events wired:
 *   onDidSaveTextDocument    → hooks/post-edit
 *   onWillSaveTextDocument   → hooks/pre-edit
 *   onDidChangeTextDocument  → hooks/pre-edit (debounced, 2s)
 *   onDidCloseTerminal       → hooks/post-command
 *   onDidExecuteTerminalCmd  → hooks/pre-command (if API available)
 */

import * as vscode from 'vscode';
import type { IBuddyClient } from './types.js';

// ============================================================================
// Debounce helper (avoids flooding on rapid keystrokes)
// ============================================================================

function debounce<T extends (...args: Parameters<T>) => void>(
  fn: T,
  delayMs: number,
): (...args: Parameters<T>) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: Parameters<T>) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
}

// ============================================================================
// Registration
// ============================================================================

export function registerEventHooks(
  context: vscode.ExtensionContext,
  mcpClient: IBuddyClient,
): void {

  // Guard: only fire hooks when MCP is ready
  const isReady = () => mcpClient.status === 'ready';

  // ── Post-edit: file saved ─────────────────────────────────────────────────
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(async (doc) => {
      if (!isReady()) return;
      // Skip unsaved/untitled files and Buddy's own storage files
      if (doc.isUntitled) return;
      if (doc.fileName.includes('.buddy')) return;

      await safeTool(mcpClient, 'hooks/post-edit', {
        file:     doc.fileName,
        metadata: {
          language:    doc.languageId,
          lineCount:   doc.lineCount,
          savedAt:     new Date().toISOString(),
        },
      });
    }),
  );

  // ── Pre-edit: file about to be saved ─────────────────────────────────────
  context.subscriptions.push(
    vscode.workspace.onWillSaveTextDocument(async (event) => {
      if (!isReady()) return;
      if (event.document.isUntitled) return;
      if (event.document.fileName.includes('.buddy')) return;

      await safeTool(mcpClient, 'hooks/pre-edit', {
        file:     event.document.fileName,
        metadata: {
          reason:   event.reason === vscode.TextDocumentSaveReason.Manual ? 'manual' :
                    event.reason === vscode.TextDocumentSaveReason.AfterDelay ? 'auto' : 'focusOut',
          language: event.document.languageId,
        },
      });
    }),
  );

  // ── Pre-edit: text changed (debounced 2s) ─────────────────────────────────
  // Used by workers like typecheck-worker and lint-worker for live feedback
  const debouncedTextChange = debounce(async (doc: vscode.TextDocument) => {
    if (!isReady()) return;
    if (doc.isUntitled) return;
    if (doc.uri.scheme !== 'file') return;
    if (doc.fileName.includes('.buddy')) return;

    await safeTool(mcpClient, 'hooks/pre-edit', {
      file:     doc.fileName,
      metadata: {
        trigger:  'text-change',
        language: doc.languageId,
      },
    });
  }, 2_000);

  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.contentChanges.length > 0) {
        debouncedTextChange(event.document);
      }
    }),
  );

  // ── Post-command: terminal closed ─────────────────────────────────────────
  context.subscriptions.push(
    vscode.window.onDidCloseTerminal(async (terminal) => {
      if (!isReady()) return;

      await safeTool(mcpClient, 'hooks/post-command', {
        command:  terminal.name,
        metadata: {
          exitStatus: terminal.exitStatus?.code,
          closedAt:   new Date().toISOString(),
        },
      });
    }),
  );

  // ── Pre-command: terminal opened / command about to run ───────────────────
  context.subscriptions.push(
    vscode.window.onDidOpenTerminal(async (terminal) => {
      if (!isReady()) return;

      await safeTool(mcpClient, 'hooks/pre-command', {
        command:  terminal.name,
        metadata: {
          openedAt: new Date().toISOString(),
        },
      });
    }),
  );

  // ── Active editor changed: notify hooks/route for context switching ────────
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(async (editor) => {
      if (!isReady()) return;
      if (!editor) return;
      if (editor.document.isUntitled) return;
      if (editor.document.uri.scheme !== 'file') return;

      await safeTool(mcpClient, 'hooks/route', {
        file:     editor.document.fileName,
        language: editor.document.languageId,
        trigger:  'editor-change',
      }).catch(() => { /* hooks/route may not exist in all builds */ });
    }),
  );
}

// ============================================================================
// Safe tool call helper — never throws, logs errors silently
// ============================================================================

async function safeTool(
  client: IBuddyClient,
  toolName: string,
  args: Record<string, unknown>,
): Promise<void> {
  try {
    await client.tool(toolName, args);
  } catch {
    // Hooks are best-effort — a failed hook must never crash the extension
  }
}
