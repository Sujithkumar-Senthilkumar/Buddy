/**
 * Buddy VS Code Extension — Entry Point (Phase 14)
 *
 * VS Code calls activate() when the extension loads (onStartupFinished).
 * This wires together all 14 phases:
 *   1. Starts the MCP server (Phase 1) as a child process
 *   2. Registers the @buddy chat participant (this file + chat-participant.ts)
 *   3. Registers VS Code event hooks → MCP hooks (event-hooks.ts)
 *   4. Registers the sidebar panel (sidebar/panel.ts)
 *   5. Registers commands: buddy.startMCP, buddy.stopMCP, buddy.showDashboard
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { MCPClient } from './mcp-client.js';
import { registerChatParticipant } from './chat-participant.js';
import { registerEventHooks } from './event-hooks.js';
import { BuddyDashboardPanel } from './sidebar/panel.js';
import type { BuddyConfig } from './types.js';
import { DEFAULT_BUDDY_CONFIG } from './types.js';

// ============================================================================
// Module-level state (alive for the extension lifetime)
// ============================================================================

let mcpClient: MCPClient | undefined;
let outputChannel: vscode.OutputChannel | undefined;
let statusBarItem: vscode.StatusBarItem | undefined;

// ============================================================================
// activate
// ============================================================================

export async function activate(context: vscode.ExtensionContext): Promise<void> {

  // ── Output channel (shared log sink) ────────────────────────────────────
  outputChannel = vscode.window.createOutputChannel('Buddy');
  context.subscriptions.push(outputChannel);

  outputChannel.appendLine('Buddy extension activating…');

  // ── Read config ──────────────────────────────────────────────────────────
  const cfg = readConfig();

  // ── Status bar item ──────────────────────────────────────────────────────
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'buddy.showDashboard';
  setStatusBar('stopped');
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  // ── MCP Client ───────────────────────────────────────────────────────────
  const serverPath = path.join(context.extensionPath, 'src', 'mcp', 'server-entry.ts');

  // Get GitHub token so the agent subprocess can call the Copilot API.
  // Priority: VS Code GitHub auth → buddy.githubToken setting → buddy.openaiApiKey setting
  let githubToken: string | undefined;
  try {
    const session = await vscode.authentication.getSession(
      'github',
      ['copilot', 'read:user'],
      // createIfNone: true prompts the user to sign in if no session exists
      { createIfNone: true },
    );
    githubToken = session?.accessToken;
    if (githubToken) outputChannel.appendLine('GitHub auth: token acquired via VS Code session');
  } catch {
    outputChannel.appendLine('[WARN] GitHub auth: getSession failed — falling back to settings');
  }

  // Fall back to workspace / user settings if VS Code auth did not yield a token
  const buddyCfgSection = vscode.workspace.getConfiguration('buddy');
  if (!githubToken) {
    const settingToken: string | undefined = buddyCfgSection.get('githubToken');
    if (settingToken) {
      githubToken = settingToken;
      outputChannel.appendLine('GitHub auth: token loaded from buddy.githubToken setting');
    }
  }
  const openaiApiKey: string | undefined = buddyCfgSection.get('openaiApiKey');

  if (!githubToken && !openaiApiKey) {
    outputChannel.appendLine(
      '[WARN] No LLM credentials found. Agent tasks will fail until you sign in to GitHub ' +
      'or set buddy.githubToken / buddy.openaiApiKey in VS Code settings.',
    );
  }

  // Build the env block forwarded to the MCP server process
  const mcpEnv: Record<string, string> = {};
  if (githubToken)  mcpEnv['GITHUB_TOKEN']   = githubToken;
  if (openaiApiKey) mcpEnv['OPENAI_API_KEY']  = openaiApiKey;

  mcpClient = new MCPClient({
    serverPath,
    // Each agent/spawn call awaits a full LLM round-trip (up to ~30s each).
    // With multiple agents running in parallel, allow 2 minutes total.
    callTimeoutMs: 120_000,
    logChannel: outputChannel,
    env: Object.keys(mcpEnv).length > 0 ? mcpEnv : undefined,
  });

  // Mirror MCP status to status bar
  mcpClient.on('statusChanged', (status: string) => {
    setStatusBar(status as 'stopped' | 'starting' | 'ready' | 'error');
  });

  // ── Register commands ────────────────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('buddy.startMCP', async () => {
      try {
        outputChannel!.show(true);
        await mcpClient!.start();
        vscode.window.showInformationMessage('Buddy MCP server started.');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`Buddy: Failed to start MCP server — ${msg}`);
        outputChannel!.appendLine(`[ERROR] start: ${msg}`);
      }
    }),

    vscode.commands.registerCommand('buddy.stopMCP', async () => {
      await mcpClient!.stop();
      vscode.window.showInformationMessage('Buddy MCP server stopped.');
    }),

    vscode.commands.registerCommand('buddy.showDashboard', () => {
      vscode.commands.executeCommand('buddy.dashboard.focus');
    }),

    vscode.commands.registerCommand('buddy.openOutput', () => {
      outputChannel!.show();
    }),
  );

  // ── Sidebar panel ────────────────────────────────────────────────────────
  const dashboardPanel = new BuddyDashboardPanel(context.extensionUri, mcpClient);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      BuddyDashboardPanel.viewType,
      dashboardPanel,
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
  );

  // ── Chat participant (@buddy) ─────────────────────────────────────────────
  registerChatParticipant(context, mcpClient);

  // ── VS Code event hooks → MCP hooks ──────────────────────────────────────
  registerEventHooks(context, mcpClient);

  // ── Auto-start MCP server if configured ──────────────────────────────────
  if (cfg.autoStart) {
    // Delay slightly to not block VS Code startup
    setTimeout(async () => {
      try {
        await mcpClient!.start();
        outputChannel!.appendLine('MCP server auto-started.');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        outputChannel!.appendLine(`[WARN] Auto-start failed: ${msg}`);
        // Show a non-blocking notification
        vscode.window.showWarningMessage(
          `Buddy: MCP auto-start failed. Use "Buddy: Start MCP Server" to retry.`,
          'Start Now',
        ).then(choice => {
          if (choice === 'Start Now') {
            vscode.commands.executeCommand('buddy.startMCP');
          }
        });
      }
    }, 2_000);
  }

  outputChannel.appendLine('Buddy extension activated.');
}

// ============================================================================
// deactivate
// ============================================================================

export async function deactivate(): Promise<void> {
  if (mcpClient) {
    await mcpClient.stop();
    mcpClient = undefined;
  }
  outputChannel?.appendLine('Buddy extension deactivated.');
}

// ============================================================================
// Helpers
// ============================================================================

function setStatusBar(status: 'stopped' | 'starting' | 'ready' | 'error'): void {
  if (!statusBarItem) return;
  const icons: Record<typeof status, string> = {
    stopped:  '$(circle-slash)',
    starting: '$(loading~spin)',
    ready:    '$(check)',
    error:    '$(error)',
  };
  statusBarItem.text  = `${icons[status]} Buddy`;
  statusBarItem.tooltip = `Buddy MCP: ${status}`;
  statusBarItem.backgroundColor =
    status === 'error'
      ? new vscode.ThemeColor('statusBarItem.errorBackground')
      : undefined;
}

function readConfig(): BuddyConfig {
  const ws = vscode.workspace.getConfiguration('buddy');
  return {
    sonaEnabled:     ws.get<boolean>('sonaEnabled',         DEFAULT_BUDDY_CONFIG.sonaEnabled),
    autoStart:       ws.get<boolean>('autoStart',           DEFAULT_BUDDY_CONFIG.autoStart),
    maxAgents:       ws.get<number> ('maxAgents',           DEFAULT_BUDDY_CONFIG.maxAgents),
    defaultTopology: ws.get         ('defaultTopology',     DEFAULT_BUDDY_CONFIG.defaultTopology),
    logLevel:        ws.get         ('logLevel',            DEFAULT_BUDDY_CONFIG.logLevel),
  };
}
