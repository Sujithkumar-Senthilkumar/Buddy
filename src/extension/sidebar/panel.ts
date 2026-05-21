/**
 * Buddy VS Code Extension — Sidebar Panel (Phase 14)
 *
 * Provides the BuddyDashboardPanel WebviewViewProvider that renders
 * the Buddy sidebar (agent list, swarm view, memory view) using
 * a React app bundled at dist/sidebar/sidebar.js.
 *
 * Communication:
 *   Extension Host → Webview:  webviewView.webview.postMessage()
 *   Webview → Extension Host:  webview.onDidReceiveMessage()
 *
 * Message types are defined in types.ts.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import type { MCPClient } from '../mcp-client.js';
import type {
  WebviewToExtensionMessage,
  ExtensionToWebviewMessage,
  AgentInfo,
  SwarmInfo,
  MemoryItem,
  SystemHealth,
  AgentType,
  SwarmTopology,
} from '../types.js';

// ============================================================================
// BuddyDashboardPanel
// ============================================================================

export class BuddyDashboardPanel implements vscode.WebviewViewProvider {

  public static readonly viewType = 'buddy.dashboard';

  private _view?: vscode.WebviewView;
  private _refreshInterval?: ReturnType<typeof setInterval>;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly mcpClient: MCPClient,
  ) {}

  // --------------------------------------------------------------------------
  // WebviewViewProvider implementation
  // --------------------------------------------------------------------------

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    webviewView.webview.html = this.getHtml(webviewView.webview);

    // Handle messages from React UI
    webviewView.webview.onDidReceiveMessage(async (message: WebviewToExtensionMessage) => {
      await this.handleWebviewMessage(message, webviewView);
    });

    // Send initial MCP status on load
    this.postMessage({
      command: 'mcpStatus',
      data:    this.mcpClient.status,
    });

    // Auto-refresh every 5 seconds when visible
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        this.startAutoRefresh(webviewView);
      } else {
        this.stopAutoRefresh();
      }
    });

    // MCP status changes → notify the webview
    this.mcpClient.on('statusChanged', (status: string) => {
      this.postMessage({ command: 'mcpStatus', data: status as import('../types.js').MCPClientStatus });
    });

    if (webviewView.visible) {
      this.startAutoRefresh(webviewView);
    }
  }

  // --------------------------------------------------------------------------
  // Message handler (Webview → Extension Host)
  // --------------------------------------------------------------------------

  private async handleWebviewMessage(
    message: WebviewToExtensionMessage,
    webviewView: vscode.WebviewView,
  ): Promise<void> {

    if (this.mcpClient.status !== 'ready') {
      this.postMessage({ command: 'error', data: 'MCP server not running' });
      return;
    }

    try {
      switch (message.command) {

        case 'getAgents': {
          const result = await this.mcpClient.tool('agent/list', {}) as { agents?: AgentInfo[] };
          webviewView.webview.postMessage({ command: 'agents', data: result?.agents ?? [] } satisfies ExtensionToWebviewMessage);
          break;
        }

        case 'getSwarmStatus': {
          const result = await this.mcpClient.tool('swarm/status', {}) as SwarmInfo | null;
          webviewView.webview.postMessage({ command: 'swarm', data: result ?? null } satisfies ExtensionToWebviewMessage);
          break;
        }

        case 'getMemory': {
          const query = message.query || 'recent';
          const result = await this.mcpClient.tool('memory/search', {
            query, topK: 20, threshold: 0.3,
          }) as { results?: MemoryItem[] };
          webviewView.webview.postMessage({ command: 'memory', data: result?.results ?? [] } satisfies ExtensionToWebviewMessage);
          break;
        }

        case 'getHealth': {
          const result = await this.mcpClient.tool('system/health', {}) as SystemHealth;
          webviewView.webview.postMessage({ command: 'health', data: result } satisfies ExtensionToWebviewMessage);
          break;
        }

        case 'spawnAgent': {
          await this.mcpClient.tool('agent/spawn', {
            agentType: message.agentType as AgentType,
            task:      message.task,
          });
          // Refresh agent list after spawn
          const result = await this.mcpClient.tool('agent/list', {}) as { agents?: AgentInfo[] };
          webviewView.webview.postMessage({ command: 'agents', data: result?.agents ?? [] } satisfies ExtensionToWebviewMessage);
          break;
        }

        case 'terminateAgent': {
          await this.mcpClient.tool('agent/terminate', { agentId: message.agentId });
          const result = await this.mcpClient.tool('agent/list', {}) as { agents?: AgentInfo[] };
          webviewView.webview.postMessage({ command: 'agents', data: result?.agents ?? [] } satisfies ExtensionToWebviewMessage);
          break;
        }

        case 'initSwarm': {
          await this.mcpClient.tool('swarm/init', {
            topology:  message.topology as SwarmTopology,
            maxAgents: message.maxAgents,
            config:    { consensusMechanism: 'majority' },
          });
          const result = await this.mcpClient.tool('swarm/status', {}) as SwarmInfo;
          webviewView.webview.postMessage({ command: 'swarm', data: result } satisfies ExtensionToWebviewMessage);
          break;
        }

        case 'refresh': {
          await this.refreshAll(webviewView);
          break;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.postMessage({ command: 'error', data: msg });
    }
  }

  // --------------------------------------------------------------------------
  // Auto-refresh
  // --------------------------------------------------------------------------

  private startAutoRefresh(webviewView: vscode.WebviewView): void {
    this.stopAutoRefresh();
    this._refreshInterval = setInterval(() => {
      if (webviewView.visible && this.mcpClient.status === 'ready') {
        this.refreshAll(webviewView).catch(() => { /* non-critical */ });
      }
    }, 5_000);
  }

  private stopAutoRefresh(): void {
    if (this._refreshInterval) {
      clearInterval(this._refreshInterval);
      this._refreshInterval = undefined;
    }
  }

  private async refreshAll(webviewView: vscode.WebviewView): Promise<void> {
    if (this.mcpClient.status !== 'ready') return;

    const [agentResult, swarmResult, healthResult] = await Promise.allSettled([
      this.mcpClient.tool('agent/list',   {}) as Promise<{ agents?: AgentInfo[] }>,
      this.mcpClient.tool('swarm/status', {}) as Promise<SwarmInfo | null>,
      this.mcpClient.tool('system/health', {}) as Promise<SystemHealth>,
    ]);

    if (agentResult.status === 'fulfilled') {
      webviewView.webview.postMessage({ command: 'agents', data: agentResult.value?.agents ?? [] } satisfies ExtensionToWebviewMessage);
    }
    if (swarmResult.status === 'fulfilled') {
      webviewView.webview.postMessage({ command: 'swarm', data: swarmResult.value ?? null } satisfies ExtensionToWebviewMessage);
    }
    if (healthResult.status === 'fulfilled') {
      webviewView.webview.postMessage({ command: 'health', data: healthResult.value } satisfies ExtensionToWebviewMessage);
    }
  }

  // --------------------------------------------------------------------------
  // Webview HTML
  // --------------------------------------------------------------------------

  private getHtml(webview: vscode.Webview): string {
    // The sidebar JS bundle is built by Vite to dist/sidebar/sidebar.js
    const sidebarJsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'sidebar', 'sidebar.js'),
    );

    // Generate a nonce for inline scripts (CSP)
    const nonce = getNonce();

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none';
             img-src ${webview.cspSource} data:;
             style-src ${webview.cspSource} 'unsafe-inline';
             script-src 'nonce-${nonce}' ${webview.cspSource};"
  />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Buddy Dashboard</title>
  <style>
    body {
      background: var(--vscode-sideBar-background);
      color: var(--vscode-foreground);
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      margin: 0;
      padding: 0;
    }
    #root { width: 100%; height: 100vh; }
    /* Loading spinner shown before React hydrates */
    .buddy-loading {
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100vh;
      flex-direction: column;
      gap: 8px;
      opacity: 0.6;
    }
    .buddy-loading .dot {
      width: 8px; height: 8px;
      border-radius: 50%;
      background: var(--vscode-activityBarBadge-background, #0078d4);
      animation: pulse 1.2s ease-in-out infinite;
    }
    .buddy-loading .dot:nth-child(2) { animation-delay: 0.2s; }
    .buddy-loading .dot:nth-child(3) { animation-delay: 0.4s; }
    @keyframes pulse { 0%,80%,100%{transform:scale(0)} 40%{transform:scale(1)} }
  </style>
</head>
<body>
  <div id="root">
    <div class="buddy-loading">
      <div style="font-size:11px;margin-bottom:8px">Buddy loading...</div>
      <div style="display:flex;gap:4px">
        <div class="dot"></div>
        <div class="dot"></div>
        <div class="dot"></div>
      </div>
    </div>
  </div>
  <script nonce="${nonce}" src="${sidebarJsUri}"></script>
</body>
</html>`;
  }

  // --------------------------------------------------------------------------
  // Helpers
  // --------------------------------------------------------------------------

  private postMessage(message: ExtensionToWebviewMessage): void {
    this._view?.webview.postMessage(message);
  }

  dispose(): void {
    this.stopAutoRefresh();
  }
}

// ============================================================================
// Nonce helper (CSP)
// ============================================================================

function getNonce(): string {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

// ============================================================================
// Path import (Node.js built-in — available in extension host)
// ============================================================================

// Re-export panel path helper used by extension.ts
export function getSidebarDistPath(extensionPath: string): string {
  return path.join(extensionPath, 'dist', 'sidebar');
}
