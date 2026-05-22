/**
 * Buddy Sidebar — SwarmView component
 *
 * Displays the current swarm status: topology, agent count, active tasks.
 * Allows initialising a new swarm.
 */

import React, { useState } from 'react';
import type { SwarmInfo, SwarmTopology } from '../../types.js';

const TOPOLOGIES: SwarmTopology[] = ['hierarchical', 'mesh', 'adaptive', 'collective', 'hierarchical-mesh'];

const statusColor = (status?: SwarmInfo['status']): string => {
  switch (status) {
    case 'running':      return '#57a64a';
    case 'active':       return '#57a64a';
    case 'initializing': return '#f0ab00';
    case 'scaling':      return '#1ba1e2';
    case 'degraded':     return '#e51400';
    default:             return '#888';
  }
};

const styles = {
  container:   { padding: '8px 0' } as React.CSSProperties,
  header: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    marginBottom: '6px', padding: '0 4px',
  } as React.CSSProperties,
  title:       { fontSize: '11px', fontWeight: 600, textTransform: 'uppercase' as const, opacity: 0.7 },
  btn: {
    background: 'var(--vscode-button-background)',
    color: 'var(--vscode-button-foreground)',
    border: 'none', borderRadius: '3px', padding: '2px 8px',
    cursor: 'pointer', fontSize: '11px',
  } as React.CSSProperties,
  empty: { fontSize: '12px', opacity: 0.5, padding: '8px 4px', fontStyle: 'italic' } as React.CSSProperties,
  card: {
    background: 'var(--vscode-list-inactiveSelectionBackground, rgba(255,255,255,0.04))',
    borderRadius: '4px', padding: '8px',
  } as React.CSSProperties,
  row: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' } as React.CSSProperties,
  dot: (status?: SwarmInfo['status']): React.CSSProperties => ({
    width: '8px', height: '8px', borderRadius: '50%', background: statusColor(status), flexShrink: 0,
  }),
  label: { fontSize: '11px', opacity: 0.6, minWidth: '80px' } as React.CSSProperties,
  value: { fontSize: '12px', fontWeight: 500 } as React.CSSProperties,
  id:    { fontSize: '10px', opacity: 0.45, fontFamily: 'monospace' } as React.CSSProperties,
  form: { marginTop: '8px', display: 'flex', gap: '4px', flexWrap: 'wrap' as const } as React.CSSProperties,
  select: {
    flex: 1, minWidth: '80px',
    background: 'var(--vscode-input-background)',
    color: 'var(--vscode-input-foreground)',
    border: '1px solid var(--vscode-input-border, transparent)',
    borderRadius: '3px', padding: '3px 6px', fontSize: '11px',
  } as React.CSSProperties,
  numInput: {
    width: '50px',
    background: 'var(--vscode-input-background)',
    color: 'var(--vscode-input-foreground)',
    border: '1px solid var(--vscode-input-border, transparent)',
    borderRadius: '3px', padding: '3px 6px', fontSize: '11px',
    textAlign: 'center' as const,
  } as React.CSSProperties,
};

// ── Component ─────────────────────────────────────────────────────────────────

interface SwarmViewProps {
  swarm: SwarmInfo | null;
  onInitSwarm: (topology: SwarmTopology, maxAgents: number) => void;
}

export const SwarmView: React.FC<SwarmViewProps> = ({ swarm, onInitSwarm }) => {
  const [showInit, setShowInit] = useState(false);
  const [topology, setTopology] = useState<SwarmTopology>('hierarchical');
  const [maxAgents, setMaxAgents] = useState(5);

  const handleInit = () => {
    onInitSwarm(topology, maxAgents);
    setShowInit(false);
  };

  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <span style={styles.title}>Swarm</span>
        <button style={styles.btn} onClick={() => setShowInit(v => !v)}>
          {showInit ? '✕' : '+ Init'}
        </button>
      </div>

      {!swarm ? (
        <div style={styles.empty}>No active swarm</div>
      ) : (
        <div style={styles.card}>
          <div style={styles.row}>
            <div style={styles.dot(swarm.status)} />
            <span style={styles.value}>{swarm.topology}</span>
            <span style={{ ...styles.id, marginLeft: 'auto' }}>{swarm.swarmId?.slice(0, 8)}</span>
          </div>
          <div style={styles.row}>
            <span style={styles.label}>Status:</span>
            <span style={{ ...styles.value, color: statusColor(swarm.status) }}>{swarm.status}</span>
          </div>
          <div style={styles.row}>
            <span style={styles.label}>Agents:</span>
            <span style={styles.value}>{swarm.agentCount}</span>
          </div>
          <div style={styles.row}>
            <span style={styles.label}>Active tasks:</span>
            <span style={styles.value}>{swarm.activeTasks}</span>
          </div>
        </div>
      )}

      {showInit && (
        <div style={styles.form}>
          <select
            style={styles.select}
            value={topology}
            onChange={e => setTopology(e.target.value as SwarmTopology)}
          >
            {TOPOLOGIES.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
          <input
            type="number"
            style={styles.numInput}
            value={maxAgents}
            min={1} max={20}
            onChange={e => setMaxAgents(Number(e.target.value))}
            title="Max agents"
          />
          <button style={styles.btn} onClick={handleInit}>Init</button>
        </div>
      )}
    </div>
  );
};
