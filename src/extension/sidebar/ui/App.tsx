/**
 * Buddy Sidebar — App (root React component)
 *
 * Top-level component that:
 * - Acquires the VS Code API via acquireVsCodeApi()
 * - Listens for messages from the extension host
 * - Renders the AgentList, SwarmView, and MemoryView tabs
 */

import React, { useEffect, useReducer, useCallback } from 'react';
import { AgentList } from './AgentList.js';
import { SwarmView } from './SwarmView.js';
import { MemoryView } from './MemoryView.js';
import type {
  AgentInfo,
  SwarmInfo,
  MemoryItem,
  SystemHealth,
  MCPClientStatus,
  AgentType,
  SwarmTopology,
  ExtensionToWebviewMessage,
  WebviewToExtensionMessage,
} from '../../types.js';

// ── VS Code webview API ───────────────────────────────────────────────────────

declare function acquireVsCodeApi(): {
  postMessage: (message: WebviewToExtensionMessage) => void;
  setState: (state: unknown) => void;
  getState: () => unknown;
};

const vscode = acquireVsCodeApi();

// ── State ─────────────────────────────────────────────────────────────────────

type Tab = 'agents' | 'swarm' | 'memory';

interface AppState {
  tab:       Tab;
  agents:    AgentInfo[];
  swarm:     SwarmInfo | null;
  memory:    MemoryItem[];
  health:    SystemHealth | null;
  mcpStatus: MCPClientStatus;
  error:     string | null;
}

type AppAction =
  | { type: 'SET_TAB';       tab:       Tab }
  | { type: 'SET_AGENTS';    agents:    AgentInfo[] }
  | { type: 'SET_SWARM';     swarm:     SwarmInfo | null }
  | { type: 'SET_MEMORY';    memory:    MemoryItem[] }
  | { type: 'SET_HEALTH';    health:    SystemHealth }
  | { type: 'SET_STATUS';    status:    MCPClientStatus }
  | { type: 'SET_ERROR';     error:     string | null };

const initial: AppState = {
  tab:       'agents',
  agents:    [],
  swarm:     null,
  memory:    [],
  health:    null,
  mcpStatus: 'stopped',
  error:     null,
};

function reducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'SET_TAB':     return { ...state, tab:    action.tab,    error: null };
    case 'SET_AGENTS':  return { ...state, agents: action.agents,  error: null };
    case 'SET_SWARM':   return { ...state, swarm:  action.swarm,   error: null };
    case 'SET_MEMORY':  return { ...state, memory: action.memory,  error: null };
    case 'SET_HEALTH':  return { ...state, health: action.health,  error: null };
    case 'SET_STATUS':  return { ...state, mcpStatus: action.status };
    case 'SET_ERROR':   return { ...state, error:  action.error };
    default:            return state;
  }
}

// ── Styles ────────────────────────────────────────────────────────────────────

const css = {
  app: {
    display: 'flex', flexDirection: 'column' as const,
    height: '100vh', overflow: 'hidden',
    fontFamily: 'var(--vscode-font-family)',
    fontSize: 'var(--vscode-font-size)',
    color: 'var(--vscode-foreground)',
  } as React.CSSProperties,
  topBar: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    padding: '6px 8px',
    borderBottom: '1px solid var(--vscode-panel-border, rgba(255,255,255,0.1))',
    flexShrink: 0,
  } as React.CSSProperties,
  brand: { display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700, fontSize: '13px' } as React.CSSProperties,
  statusDot: (s: MCPClientStatus): React.CSSProperties => ({
    width: '7px', height: '7px', borderRadius: '50%',
    background: s === 'ready'    ? '#57a64a' :
                s === 'starting' ? '#f0ab00' :
                s === 'error'    ? '#e51400' : '#888',
  }),
  refreshBtn: {
    background: 'transparent', border: 'none',
    color: 'var(--vscode-foreground)', opacity: 0.6,
    cursor: 'pointer', fontSize: '13px', padding: '2px 4px',
  } as React.CSSProperties,
  tabs: {
    display: 'flex',
    borderBottom: '1px solid var(--vscode-panel-border, rgba(255,255,255,0.1))',
    flexShrink: 0,
  } as React.CSSProperties,
  tab: (active: boolean): React.CSSProperties => ({
    flex: 1, padding: '6px 0', textAlign: 'center' as const,
    fontSize: '11px', cursor: 'pointer', border: 'none',
    background: 'transparent',
    color: active ? 'var(--vscode-tab-activeForeground)' : 'var(--vscode-tab-inactiveForeground)',
    borderBottom: active ? '2px solid var(--vscode-activityBarBadge-background, #0078d4)' : '2px solid transparent',
    fontWeight: active ? 600 : 400,
  }),
  content: {
    flex: 1, overflow: 'auto', padding: '0 8px',
  } as React.CSSProperties,
  error: {
    margin: '8px 4px', padding: '6px 8px', borderRadius: '4px',
    background: 'rgba(228,30,0,0.12)',
    color: 'var(--vscode-errorForeground, #f44336)',
    fontSize: '11px',
  } as React.CSSProperties,
  offline: {
    display: 'flex', flexDirection: 'column' as const, alignItems: 'center',
    justifyContent: 'center', height: '100%', gap: '8px', opacity: 0.6,
  } as React.CSSProperties,
  healthBar: {
    padding: '4px 4px 0',
    fontSize: '10px', opacity: 0.5,
    display: 'flex', gap: '12px',
  } as React.CSSProperties,
};

// ── App ───────────────────────────────────────────────────────────────────────

export const App: React.FC = () => {
  const [state, dispatch] = useReducer(reducer, initial);

  // ── Message listener (extension host → webview) ──────────────────────────
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const msg = event.data as ExtensionToWebviewMessage;
      switch (msg.command) {
        case 'agents':    dispatch({ type: 'SET_AGENTS', agents: msg.data });   break;
        case 'swarm':     dispatch({ type: 'SET_SWARM',  swarm:  msg.data });   break;
        case 'memory':    dispatch({ type: 'SET_MEMORY', memory: msg.data });   break;
        case 'health':    dispatch({ type: 'SET_HEALTH', health: msg.data });   break;
        case 'mcpStatus': dispatch({ type: 'SET_STATUS', status: msg.data });   break;
        case 'error':     dispatch({ type: 'SET_ERROR',  error:  msg.data });   break;
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  // ── Refresh current tab ──────────────────────────────────────────────────
  const refresh = useCallback(() => {
    vscode.postMessage({ command: 'refresh' });
  }, []);

  // ── Load data when tab changes ────────────────────────────────────────────
  useEffect(() => {
    switch (state.tab) {
      case 'agents': vscode.postMessage({ command: 'getAgents' });      break;
      case 'swarm':  vscode.postMessage({ command: 'getSwarmStatus' }); break;
      case 'memory': vscode.postMessage({ command: 'getMemory' });      break;
    }
  }, [state.tab]);

  // ── Handlers ─────────────────────────────────────────────────────────────
  const handleTerminate = (agentId: string) => {
    vscode.postMessage({ command: 'terminateAgent', agentId });
  };

  const handleSpawn = (agentType: AgentType, task: string) => {
    vscode.postMessage({ command: 'spawnAgent', agentType, task });
  };

  const handleInitSwarm = (topology: SwarmTopology, maxAgents: number) => {
    vscode.postMessage({ command: 'initSwarm', topology, maxAgents });
  };

  const handleMemorySearch = (query: string) => {
    vscode.postMessage({ command: 'getMemory', query });
  };

  // ── Render ────────────────────────────────────────────────────────────────

  if (state.mcpStatus === 'stopped' || state.mcpStatus === 'error') {
    return (
      <div style={css.app}>
        <div style={css.offline}>
          <div style={{ fontSize: '24px' }}>🤖</div>
          <div style={{ fontWeight: 700 }}>Buddy</div>
          <div style={{ fontSize: '11px' }}>
            MCP server {state.mcpStatus === 'error' ? 'error' : 'offline'}
          </div>
          <div style={{ fontSize: '10px', textAlign: 'center' }}>
            Run <code>Buddy: Start MCP Server</code>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={css.app}>
      {/* Top bar */}
      <div style={css.topBar}>
        <div style={css.brand}>
          <div style={css.statusDot(state.mcpStatus)} title={state.mcpStatus} />
          Buddy
          {state.mcpStatus === 'starting' && <span style={{ fontSize: '10px', opacity: 0.5 }}>starting…</span>}
        </div>
        <button style={css.refreshBtn} onClick={refresh} title="Refresh">↻</button>
      </div>

      {/* Health bar */}
      {state.health && (
        <div style={css.healthBar}>
          <span>🔧 {state.health.metrics.registeredTools} tools</span>
          <span>🔗 {state.health.metrics.activeSessions} sessions</span>
          <span>📊 {state.health.metrics.totalRequests} req</span>
        </div>
      )}

      {/* Error banner */}
      {state.error && (
        <div style={css.error} onClick={() => dispatch({ type: 'SET_ERROR', error: null })}>
          ⚠ {state.error}
        </div>
      )}

      {/* Tab bar */}
      <div style={css.tabs}>
        {(['agents', 'swarm', 'memory'] as Tab[]).map(t => (
          <button
            key={t}
            style={css.tab(state.tab === t)}
            onClick={() => dispatch({ type: 'SET_TAB', tab: t })}
          >
            {t === 'agents' ? `Agents (${state.agents.length})` :
             t === 'swarm'  ? 'Swarm' : 'Memory'}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div style={css.content}>
        {state.tab === 'agents' && (
          <AgentList
            agents={state.agents}
            onTerminate={handleTerminate}
            onSpawn={handleSpawn}
          />
        )}
        {state.tab === 'swarm' && (
          <SwarmView
            swarm={state.swarm}
            onInitSwarm={handleInitSwarm}
          />
        )}
        {state.tab === 'memory' && (
          <MemoryView
            items={state.memory}
            onSearch={handleMemorySearch}
          />
        )}
      </div>
    </div>
  );
};
