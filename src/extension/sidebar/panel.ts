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
import type { IBuddyClient } from '../types.js';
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
    private readonly mcpClient: IBuddyClient,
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

    // Send initial MCP status after a short delay so the webview JS is ready
    setTimeout(() => {
      this.postMessage({ command: 'mcpStatus', data: this.mcpClient.status });
    }, 300);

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

    // getStatus is always allowed — webview uses it on startup to get current status
    if (message.command === 'getStatus') {
      this.postMessage({ command: 'mcpStatus', data: this.mcpClient.status });
      return;
    }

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
          const result = await this.mcpClient.tool('swarm/status', {}) as { swarms?: SwarmInfo[]; total?: number; running?: number };
          // Pick the first running swarm to show in the sidebar, or null if none
          const active = result?.swarms?.find(s => s.status === 'running') ?? result?.swarms?.[0] ?? null;
          webviewView.webview.postMessage({ command: 'swarm', data: active } satisfies ExtensionToWebviewMessage);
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
    const nonce = getNonce();

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none';
             style-src 'unsafe-inline';
             script-src 'nonce-${nonce}';"
  />
  <meta name="viewport" content="width=device-width,initial-scale=1.0"/>
  <title>Buddy</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{background:var(--vscode-sideBar-background);color:var(--vscode-foreground);
      font-family:var(--vscode-font-family);font-size:var(--vscode-font-size,12px);
      display:flex;flex-direction:column;height:100vh;overflow:hidden}
    /* top bar */
    #topbar{display:flex;align-items:center;justify-content:space-between;
      padding:6px 8px;border-bottom:1px solid var(--vscode-panel-border,rgba(128,128,128,.3));
      flex-shrink:0}
    #brand{display:flex;align-items:center;gap:6px;font-weight:700;font-size:13px}
    #statusDot{width:8px;height:8px;border-radius:50%;background:#888;flex-shrink:0;
      transition:background .3s}
    #statusDot.ready{background:#57a64a}
    #statusDot.starting{background:#f0ab00;animation:blink 1s infinite}
    #statusDot.error{background:#e51400}
    @keyframes blink{0%,100%{opacity:1}50%{opacity:.3}}
    #refreshBtn{background:none;border:none;color:var(--vscode-foreground);
      opacity:.6;cursor:pointer;font-size:14px;padding:2px 4px;line-height:1}
    #refreshBtn:hover{opacity:1}
    /* health bar */
    #healthBar{padding:3px 8px;font-size:10px;opacity:.5;
      border-bottom:1px solid var(--vscode-panel-border,rgba(128,128,128,.3));
      flex-shrink:0;display:flex;gap:12px}
    /* tabs */
    #tabs{display:flex;flex-shrink:0;
      border-bottom:1px solid var(--vscode-panel-border,rgba(128,128,128,.3))}
    .tab{flex:1;padding:6px 0;text-align:center;font-size:11px;cursor:pointer;
      border:none;background:none;color:var(--vscode-tab-inactiveForeground);
      border-bottom:2px solid transparent}
    .tab.active{color:var(--vscode-tab-activeForeground,var(--vscode-foreground));
      border-bottom-color:var(--vscode-activityBarBadge-background,#0078d4);font-weight:600}
    /* content */
    #content{flex:1;overflow:auto;padding:6px 8px}
    .section-title{font-size:10px;font-weight:600;text-transform:uppercase;
      opacity:.6;padding:4px 0 6px}
    /* agent row */
    .agent-row{display:flex;align-items:center;gap:6px;padding:5px 6px;
      border-radius:4px;margin-bottom:3px;
      background:var(--vscode-list-inactiveSelectionBackground,rgba(128,128,128,.1))}
    .dot{width:8px;height:8px;border-radius:50%;flex-shrink:0}
    .dot.idle{background:#57a64a}.dot.busy{background:#f0ab00}
    .dot.done{background:#1ba1e2}.dot.error{background:#e51400}.dot.terminated{background:#888}
    .agent-type{font-size:11px;font-weight:600;min-width:68px}
    .agent-id{font-size:10px;opacity:.4;font-family:monospace}
    .agent-task{font-size:11px;opacity:.7;flex:1;overflow:hidden;
      text-overflow:ellipsis;white-space:nowrap}
    .kill-btn{background:none;border:1px solid var(--vscode-errorForeground,#f44);
      color:var(--vscode-errorForeground,#f44);border-radius:3px;
      padding:1px 5px;cursor:pointer;font-size:10px;flex-shrink:0}
    /* swarm card */
    .card{background:var(--vscode-list-inactiveSelectionBackground,rgba(128,128,128,.1));
      border-radius:4px;padding:8px;margin-bottom:6px}
    .card-row{display:flex;align-items:center;gap:6px;margin-bottom:4px;font-size:11px}
    .card-label{opacity:.6;min-width:80px}
    .card-value{font-weight:500}
    /* memory */
    .mem-item{background:var(--vscode-list-inactiveSelectionBackground,rgba(128,128,128,.1));
      border-radius:4px;padding:6px 8px;margin-bottom:4px}
    .mem-type{font-size:9px;font-weight:700;text-transform:uppercase;border-radius:2px;
      padding:1px 4px;color:#fff;display:inline-block;margin-bottom:3px}
    .mem-content{font-size:11px;opacity:.85;word-break:break-word;
      display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
    .mem-ts{font-size:10px;opacity:.4;margin-top:3px}
    /* search bar */
    .search-row{display:flex;gap:4px;margin-bottom:8px}
    input,select{flex:1;background:var(--vscode-input-background);
      color:var(--vscode-input-foreground);
      border:1px solid var(--vscode-input-border,transparent);
      border-radius:3px;padding:3px 6px;font-size:11px;font-family:inherit}
    .btn{background:var(--vscode-button-background);
      color:var(--vscode-button-foreground);
      border:none;border-radius:3px;padding:3px 9px;
      cursor:pointer;font-size:11px;flex-shrink:0}
    .btn:hover{opacity:.9}
    /* error banner */
    #errorBanner{display:none;margin:4px 0;padding:5px 8px;border-radius:4px;
      background:rgba(228,30,0,.12);color:var(--vscode-errorForeground,#f44);
      font-size:11px;cursor:pointer}
    .empty{font-size:11px;opacity:.5;padding:8px 2px;font-style:italic}
    /* offline screen */
    #offline{display:flex;flex-direction:column;align-items:center;
      justify-content:center;height:100%;gap:8px;opacity:.6;text-align:center;padding:16px}
    #offline .icon{font-size:28px;margin-bottom:4px}
  </style>
</head>
<body>
<div id="app">
  <!-- offline state -->
  <div id="offline">
    <div class="icon">🤖</div>
    <div style="font-weight:700;font-size:14px">Buddy</div>
    <div style="font-size:11px" id="offlineMsg">MCP server offline</div>
    <div style="font-size:10px;margin-top:4px">Run <code>Buddy: Start MCP Server</code></div>
  </div>
  <!-- main UI (hidden until ready) -->
  <div id="main" style="display:none;flex-direction:column;height:100vh">
    <div id="topbar">
      <div id="brand"><div id="statusDot"></div>Buddy</div>
      <button id="refreshBtn" title="Refresh">↻</button>
    </div>
    <div id="healthBar"></div>
    <div id="errorBanner" onclick="this.style.display='none'"></div>
    <div id="tabs">
      <button class="tab active" data-tab="agents">Agents (0)</button>
      <button class="tab"        data-tab="swarm">Swarm</button>
      <button class="tab"        data-tab="memory">Memory</button>
    </div>
    <div id="content">
      <!-- agents tab -->
      <div id="tab-agents">
        <div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0 6px">
          <span class="section-title" style="padding:0">Agents</span>
          <button class="btn" id="spawnToggleBtn">+ Spawn</button>
        </div>
        <div id="spawnForm" style="display:none;margin-bottom:8px">
          <div class="search-row">
            <select id="spawnType">
              <option>coder</option><option>tester</option><option>reviewer</option>
              <option>architect</option><option>security</option><option>devops</option>
              <option>researcher</option><option>docs</option>
              <option>frontend</option><option>backend</option>
            </select>
            <input id="spawnTask" placeholder="Describe the task..."/>
            <button class="btn" id="doSpawnBtn">Go</button>
          </div>
        </div>
        <div id="agentList"><div class="empty">No active agents</div></div>
      </div>
      <!-- swarm tab -->
      <div id="tab-swarm" style="display:none">
        <div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0 6px">
          <span class="section-title" style="padding:0">Swarm</span>
          <button class="btn" id="swarmInitToggleBtn">+ Init</button>
        </div>
        <div id="swarmInitForm" style="display:none;margin-bottom:8px">
          <div class="search-row">
            <select id="swarmTopo">
              <option>hierarchical</option><option>mesh</option>
              <option>adaptive</option><option>collective</option>
              <option>hierarchical-mesh</option>
            </select>
            <input id="swarmMax" type="number" value="5" min="1" max="20" style="flex:0;width:50px;text-align:center"/>
            <button class="btn" id="doInitSwarmBtn">Init</button>
          </div>
        </div>
        <div id="swarmCard"><div class="empty">No active swarm</div></div>
      </div>
      <!-- memory tab -->
      <div id="tab-memory" style="display:none">
        <div class="search-row" style="margin-top:4px">
          <input id="memQuery" placeholder="Search memories..."/>
          <button class="btn" id="doMemSearchBtn">Search</button>
        </div>
        <div id="memList"><div class="empty">No memories yet</div></div>
      </div>
    </div>
  </div>
</div>

<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
let state = { tab:'agents', agents:[], swarm:null, memory:[], health:null, status:'stopped' };

const TYPE_COLORS = {fact:'#1ba1e2',decision:'#7b68ee',code:'#57a64a',
  error:'#e51400',pattern:'#f0ab00',result:'#00bcd4',context:'#9e9e9e'};
const STATUS_COLORS = {idle:'#57a64a',busy:'#f0ab00',done:'#1ba1e2',error:'#e51400',terminated:'#888'};

function switchTab(btn) {
  document.querySelectorAll('.tab').forEach(t=>t.classList.remove('active'));
  btn.classList.add('active');
  state.tab = btn.dataset.tab;
  document.querySelectorAll('#content>div').forEach(d=>d.style.display='none');
  document.getElementById('tab-'+state.tab).style.display='';
  if(state.tab==='agents')   vscode.postMessage({command:'getAgents'});
  if(state.tab==='swarm')    vscode.postMessage({command:'getSwarmStatus'});
  if(state.tab==='memory')   vscode.postMessage({command:'getMemory'});
}

function setStatus(s) {
  state.status = s;
  const dot = document.getElementById('statusDot');
  dot.className = s;
  const main = document.getElementById('main');
  const off  = document.getElementById('offline');
  if(s==='ready') {
    main.style.display='flex'; off.style.display='none';
    // Load initial data now that MCP is ready
    vscode.postMessage({command:'getAgents'});
  } else if(s==='starting') {
    main.style.display='none'; off.style.display='flex';
    document.getElementById('offlineMsg').textContent='MCP server starting\u2026';
  } else {
    main.style.display='none'; off.style.display='flex';
    document.getElementById('offlineMsg').textContent = s==='error'?'MCP server error':'MCP server offline';
  }
}

function renderAgents(agents) {
  state.agents = agents||[];
  const tab = document.querySelector('.tab[data-tab="agents"]');
  if(tab) tab.textContent='Agents ('+state.agents.length+')';
  const el = document.getElementById('agentList');
  if(!state.agents.length){ el.innerHTML='<div class="empty">No active agents</div>'; return; }
  el.innerHTML = state.agents.map(a=>\`
    <div class="agent-row">
      <div class="dot \${a.status||'idle'}" title="\${a.status}"></div>
      <span class="agent-type">\${a.type}</span>
      <span class="agent-id">\${(a.id||'').slice(0,8)}</span>
      <span class="agent-task" title="\${a.currentTask||''}">\${a.currentTask||a.status||''}</span>
      <button class="kill-btn" data-agent-id="\${a.id}">✕</button>
    </div>\`).join('');
}

function renderSwarm(swarm) {
  state.swarm = swarm;
  const el = document.getElementById('swarmCard');
  if(!swarm){ el.innerHTML='<div class="empty">No active swarm</div>'; return; }
  const sc = {running:'#57a64a',active:'#57a64a',initializing:'#f0ab00',scaling:'#1ba1e2',degraded:'#e51400',stopped:'#888'};
  el.innerHTML=\`<div class="card">
    <div class="card-row">
      <div class="dot" style="background:\${sc[swarm.status]||'#888'}"></div>
      <span class="card-value">\${swarm.topology||'?'}</span>
      <span style="margin-left:auto;font-size:10px;opacity:.4">\${(swarm.swarmId||'').slice(0,8)}</span>
    </div>
    <div class="card-row"><span class="card-label">Status:</span>
      <span class="card-value" style="color:\${sc[swarm.status]||'#888'}">\${swarm.status}</span></div>
    <div class="card-row"><span class="card-label">Agents:</span>
      <span class="card-value">\${swarm.agentCount||0}</span></div>
    <div class="card-row"><span class="card-label">Active tasks:</span>
      <span class="card-value">\${swarm.activeTasks||0}</span></div>
  </div>\`;
}

function renderMemory(items) {
  state.memory = items||[];
  const el = document.getElementById('memList');
  if(!state.memory.length){ el.innerHTML='<div class="empty">No memories yet</div>'; return; }
  el.innerHTML = state.memory.map(m=>{
    const col = TYPE_COLORS[m.type]||'#888';
    const sim = m.similarity!=null ? \` <span style="opacity:.45;font-size:10px">(\${Math.round(m.similarity*100)}%)</span>\` : '';
    const ts = m.timestamp ? new Date(m.timestamp).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
    return \`<div class="mem-item">
      <span class="mem-type" style="background:\${col}">\${m.type||'mem'}</span>\${sim}
      \${m.namespace?'<span style="font-size:10px;opacity:.45;margin-left:4px">'+m.namespace+'</span>':''}
      <div class="mem-content">\${m.content||''}</div>
      <div class="mem-ts">\${ts}</div>
    </div>\`;
  }).join('');
}

function renderHealth(h) {
  state.health = h;
  if(!h) return;
  const uptimeSec = Math.floor((h.uptime||0)/1000);
  document.getElementById('healthBar').innerHTML =
    \`<span>🔧 \${h.tools??'?'} tools</span>
     <span>🔗 \${h.sessions??'?'} sessions</span>
     <span>⏱ \${uptimeSec}s uptime</span>\`;
}

function showError(msg) {
  const el = document.getElementById('errorBanner');
  el.textContent = '⚠ '+msg; el.style.display='block';
  setTimeout(()=>el.style.display='none', 5000);
}

// Actions
function toggleSpawn() {
  const f=document.getElementById('spawnForm');
  f.style.display=f.style.display==='none'?'':'none';
}
function doSpawn() {
  const type = document.getElementById('spawnType').value;
  const task = document.getElementById('spawnTask').value.trim();
  if(!task) return;
  vscode.postMessage({command:'spawnAgent',agentType:type,task});
  document.getElementById('spawnTask').value='';
  document.getElementById('spawnForm').style.display='none';
}
function doTerminate(agentId) {
  vscode.postMessage({command:'terminateAgent',agentId});
}
function toggleSwarmInit() {
  const f=document.getElementById('swarmInitForm');
  f.style.display=f.style.display==='none'?'':'none';
}
function doInitSwarm() {
  const topology = document.getElementById('swarmTopo').value;
  const maxAgents = parseInt(document.getElementById('swarmMax').value)||5;
  vscode.postMessage({command:'initSwarm',topology,maxAgents});
  document.getElementById('swarmInitForm').style.display='none';
}
function doMemSearch() {
  const query = document.getElementById('memQuery').value.trim()||'recent';
  vscode.postMessage({command:'getMemory',query});
}

// Wire up all event listeners (no onclick attributes — blocked by CSP)
document.querySelectorAll('.tab').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn));
});
document.getElementById('refreshBtn').addEventListener('click', () => {
  vscode.postMessage({command:'refresh'});
});
document.getElementById('spawnToggleBtn').addEventListener('click', toggleSpawn);
document.getElementById('doSpawnBtn').addEventListener('click', doSpawn);
document.getElementById('spawnTask').addEventListener('keydown', e => { if(e.key==='Enter') doSpawn(); });
document.getElementById('swarmInitToggleBtn').addEventListener('click', toggleSwarmInit);
document.getElementById('doInitSwarmBtn').addEventListener('click', doInitSwarm);
document.getElementById('doMemSearchBtn').addEventListener('click', doMemSearch);
document.getElementById('memQuery').addEventListener('keydown', e => { if(e.key==='Enter') doMemSearch(); });

// Event delegation for dynamically-rendered kill buttons
document.getElementById('agentList').addEventListener('click', e => {
  const btn = e.target.closest('.kill-btn');
  if(btn && btn.dataset.agentId) doTerminate(btn.dataset.agentId);
});

// Message listener
window.addEventListener('message', e => {
  const msg = e.data;
  switch(msg.command) {
    case 'agents':    renderAgents(msg.data); break;
    case 'swarm':     renderSwarm(msg.data);  break;
    case 'memory':    renderMemory(msg.data); break;
    case 'health':    renderHealth(msg.data); break;
    case 'mcpStatus': setStatus(msg.data);    break;
    case 'error':     showError(msg.data);    break;
  }
});

// Refresh button
document.getElementById('refreshBtn').addEventListener('click', () => {
  vscode.postMessage({command:'refresh'});
});

// Request current MCP status on load; panel will reply with mcpStatus message
vscode.postMessage({command:'getStatus'});
</script>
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
  return extensionPath + '/dist/sidebar';
}
