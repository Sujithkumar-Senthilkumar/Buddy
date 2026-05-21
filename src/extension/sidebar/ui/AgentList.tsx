/**
 * Buddy Sidebar — AgentList component
 *
 * Displays all running agents with their status, type, and current task.
 * Allows terminating an agent or spawning a new one.
 */

import React, { useState } from 'react';
import type { AgentInfo, AgentType } from '../../types.js';

// ── Inline styles (no external CSS required) ─────────────────────────────────
const styles = {
  container: { padding: '8px 0' } as React.CSSProperties,
  header: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    marginBottom: '6px', padding: '0 4px',
  } as React.CSSProperties,
  title: { fontSize: '11px', fontWeight: 600, textTransform: 'uppercase' as const, opacity: 0.7 },
  addBtn: {
    background: 'var(--vscode-button-background)',
    color: 'var(--vscode-button-foreground)',
    border: 'none', borderRadius: '3px', padding: '2px 8px',
    cursor: 'pointer', fontSize: '11px',
  } as React.CSSProperties,
  empty: { fontSize: '12px', opacity: 0.5, padding: '8px 4px', fontStyle: 'italic' } as React.CSSProperties,
  agentRow: {
    display: 'flex', alignItems: 'center', gap: '6px',
    padding: '5px 4px', borderRadius: '4px',
    marginBottom: '2px',
    background: 'var(--vscode-list-inactiveSelectionBackground, rgba(255,255,255,0.04))',
  } as React.CSSProperties,
  badge: (status: AgentInfo['status']): React.CSSProperties => ({
    width: '8px', height: '8px', borderRadius: '50%', flexShrink: 0,
    background: status === 'busy'   ? '#f0ab00' :
                status === 'idle'   ? '#57a64a' :
                status === 'done'   ? '#1ba1e2' :
                status === 'error'  ? '#e51400' : '#888',
  }),
  agentType: { fontSize: '12px', fontWeight: 600, minWidth: '70px' } as React.CSSProperties,
  agentId:   { fontSize: '10px', opacity: 0.45, fontFamily: 'monospace' } as React.CSSProperties,
  task: { fontSize: '11px', opacity: 0.7, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const } as React.CSSProperties,
  killBtn: {
    background: 'transparent', border: '1px solid var(--vscode-errorForeground, #f44)',
    color: 'var(--vscode-errorForeground, #f44)',
    borderRadius: '3px', padding: '1px 5px', cursor: 'pointer', fontSize: '10px', flexShrink: 0,
  } as React.CSSProperties,
  spawnForm: {
    marginTop: '8px', display: 'flex', gap: '4px', flexWrap: 'wrap' as const,
  } as React.CSSProperties,
  select: {
    flex: 1, minWidth: '80px',
    background: 'var(--vscode-input-background)',
    color: 'var(--vscode-input-foreground)',
    border: '1px solid var(--vscode-input-border, transparent)',
    borderRadius: '3px', padding: '3px 6px', fontSize: '11px',
  } as React.CSSProperties,
  input: {
    flex: 2, minWidth: '100px',
    background: 'var(--vscode-input-background)',
    color: 'var(--vscode-input-foreground)',
    border: '1px solid var(--vscode-input-border, transparent)',
    borderRadius: '3px', padding: '3px 6px', fontSize: '11px',
  } as React.CSSProperties,
};

const AGENT_TYPES: AgentType[] = [
  'coder', 'tester', 'reviewer', 'architect',
  'security', 'devops', 'researcher', 'docs',
  'frontend', 'backend',
];

// ── Component ─────────────────────────────────────────────────────────────────

interface AgentListProps {
  agents: AgentInfo[];
  onTerminate: (agentId: string) => void;
  onSpawn: (agentType: AgentType, task: string) => void;
}

export const AgentList: React.FC<AgentListProps> = ({ agents, onTerminate, onSpawn }) => {
  const [showSpawn, setShowSpawn] = useState(false);
  const [spawnType, setSpawnType] = useState<AgentType>('coder');
  const [spawnTask, setSpawnTask] = useState('');

  const handleSpawn = () => {
    if (!spawnTask.trim()) return;
    onSpawn(spawnType, spawnTask.trim());
    setSpawnTask('');
    setShowSpawn(false);
  };

  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <span style={styles.title}>Agents ({agents.length})</span>
        <button style={styles.addBtn} onClick={() => setShowSpawn(v => !v)}>
          {showSpawn ? '✕' : '+ Spawn'}
        </button>
      </div>

      {agents.length === 0 && (
        <div style={styles.empty}>No active agents</div>
      )}

      {agents.map(agent => (
        <div key={agent.id} style={styles.agentRow}>
          <div style={styles.badge(agent.status)} title={agent.status} />
          <span style={styles.agentType}>{agent.type}</span>
          <span style={styles.agentId}>{agent.id.slice(0, 8)}</span>
          <span style={styles.task} title={agent.currentTask}>
            {agent.currentTask ?? agent.status}
          </span>
          <button
            style={styles.killBtn}
            onClick={() => onTerminate(agent.id)}
            title="Terminate agent"
          >✕</button>
        </div>
      ))}

      {showSpawn && (
        <div style={styles.spawnForm}>
          <select
            style={styles.select}
            value={spawnType}
            onChange={e => setSpawnType(e.target.value as AgentType)}
          >
            {AGENT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
          <input
            style={styles.input}
            placeholder="Describe the task..."
            value={spawnTask}
            onChange={e => setSpawnTask(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && handleSpawn()}
          />
          <button style={styles.addBtn} onClick={handleSpawn}>Go</button>
        </div>
      )}
    </div>
  );
};
