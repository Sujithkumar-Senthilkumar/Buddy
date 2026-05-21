/**
 * Buddy Sidebar — MemoryView component
 *
 * Displays memory items from the hybrid memory backend (SQLite + LanceDB).
 * Supports searching and browsing memories by type/namespace.
 */

import React, { useState } from 'react';
import type { MemoryItem } from '../../types.js';

const TYPE_COLORS: Record<string, string> = {
  fact:      '#1ba1e2',
  decision:  '#7b68ee',
  code:      '#57a64a',
  error:     '#e51400',
  pattern:   '#f0ab00',
  result:    '#00bcd4',
  context:   '#9e9e9e',
};

const styles = {
  container: { padding: '8px 0' } as React.CSSProperties,
  header: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    marginBottom: '6px', padding: '0 4px',
  } as React.CSSProperties,
  title: { fontSize: '11px', fontWeight: 600, textTransform: 'uppercase' as const, opacity: 0.7 },
  searchRow: { display: 'flex', gap: '4px', padding: '0 4px', marginBottom: '6px' } as React.CSSProperties,
  input: {
    flex: 1,
    background: 'var(--vscode-input-background)',
    color: 'var(--vscode-input-foreground)',
    border: '1px solid var(--vscode-input-border, transparent)',
    borderRadius: '3px', padding: '3px 6px', fontSize: '11px',
  } as React.CSSProperties,
  btn: {
    background: 'var(--vscode-button-background)',
    color: 'var(--vscode-button-foreground)',
    border: 'none', borderRadius: '3px', padding: '2px 8px',
    cursor: 'pointer', fontSize: '11px',
  } as React.CSSProperties,
  empty: { fontSize: '12px', opacity: 0.5, padding: '8px 4px', fontStyle: 'italic' } as React.CSSProperties,
  item: {
    background: 'var(--vscode-list-inactiveSelectionBackground, rgba(255,255,255,0.04))',
    borderRadius: '4px', padding: '6px 8px', marginBottom: '4px',
  } as React.CSSProperties,
  itemHeader: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '3px' } as React.CSSProperties,
  typeBadge: (type: string): React.CSSProperties => ({
    fontSize: '9px', fontWeight: 700, textTransform: 'uppercase' as const,
    background: TYPE_COLORS[type] ?? '#888',
    color: '#fff', borderRadius: '2px', padding: '1px 4px',
  }),
  ns: { fontSize: '10px', opacity: 0.5, fontFamily: 'monospace' } as React.CSSProperties,
  sim: { marginLeft: 'auto', fontSize: '10px', opacity: 0.5 } as React.CSSProperties,
  content: {
    fontSize: '11px', opacity: 0.85,
    overflow: 'hidden', display: '-webkit-box',
    WebkitLineClamp: 3, WebkitBoxOrient: 'vertical' as const,
    wordBreak: 'break-word' as const,
  } as React.CSSProperties,
  ts: { fontSize: '10px', opacity: 0.4, marginTop: '3px' } as React.CSSProperties,
};

// ── Component ─────────────────────────────────────────────────────────────────

interface MemoryViewProps {
  items: MemoryItem[];
  onSearch: (query: string) => void;
}

export const MemoryView: React.FC<MemoryViewProps> = ({ items, onSearch }) => {
  const [query, setQuery] = useState('');

  const handleSearch = () => {
    onSearch(query.trim() || 'recent');
  };

  const formatDate = (ts: string): string => {
    try {
      return new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch {
      return ts;
    }
  };

  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <span style={styles.title}>Memory ({items.length})</span>
      </div>

      <div style={styles.searchRow}>
        <input
          style={styles.input}
          placeholder="Search memories..."
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && handleSearch()}
        />
        <button style={styles.btn} onClick={handleSearch}>Search</button>
      </div>

      {items.length === 0 && (
        <div style={styles.empty}>No memories yet</div>
      )}

      {items.map(item => (
        <div key={item.id} style={styles.item}>
          <div style={styles.itemHeader}>
            <span style={styles.typeBadge(item.type ?? 'context')}>{item.type ?? 'mem'}</span>
            {item.namespace && <span style={styles.ns}>{item.namespace}</span>}
            {item.similarity != null && (
              <span style={styles.sim}>{Math.round(item.similarity * 100)}%</span>
            )}
          </div>
          <div style={styles.content}>{item.content}</div>
          <div style={styles.ts}>{formatDate(item.timestamp)}</div>
        </div>
      ))}
    </div>
  );
};
