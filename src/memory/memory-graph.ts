/**
 * Buddy Memory — Memory Graph
 *
 * Tracks causal/relational edges between memory entries.
 * Inspired by Ruflo's agentdb_causal-edge controller.
 *
 * Storage: persisted to SQLite's memory_edges table (via SQLiteBackend.getDb()).
 * In-memory adjacency list kept for fast traversal.
 *
 * Use cases:
 *   "the decision to use JWT (mem-A) caused the auth refactor (mem-B)"
 *   → addEdge('mem-A', 'mem-B', 'caused')
 *
 *   "what is related to mem-A?" → getRelated('mem-A', depth=2)
 */

import type Database from 'better-sqlite3';

// ============================================================================
// Types
// ============================================================================

export interface MemoryEdge {
  fromId: string;
  toId: string;
  relation: string;
  createdAt: Date;
}

// ============================================================================
// MemoryGraph
// ============================================================================

export class MemoryGraph {
  /** adjacency list: id → Set of connected ids */
  private readonly adj = new Map<string, Set<string>>();
  /** reverse adjacency: id → Set of ids pointing to it */
  private readonly radj = new Map<string, Set<string>>();
  /** edge metadata */
  private readonly edges = new Map<string, MemoryEdge>();

  private db: Database.Database | null = null;

  private edgeKey(fromId: string, toId: string, relation: string): string {
    return `${fromId}→${toId}|${relation}`;
  }

  // ============================================================================
  // Persistence
  // ============================================================================

  /**
   * Connect to the SQLite database for persistent edge storage.
   * Memory graph works without this (in-memory only).
   */
  connectDb(db: Database.Database): void {
    this.db = db;
    this.loadFromDb();
  }

  private loadFromDb(): void {
    if (!this.db) return;
    const rows = this.db
      .prepare('SELECT from_id, to_id, relation, created_at FROM memory_edges')
      .all() as Array<{ from_id: string; to_id: string; relation: string; created_at: number }>;

    for (const row of rows) {
      this.addToIndex(row.from_id, row.to_id, row.relation, new Date(row.created_at));
    }
  }

  private persistEdge(fromId: string, toId: string, relation: string): void {
    if (!this.db) return;
    this.db
      .prepare(`
        INSERT OR IGNORE INTO memory_edges (from_id, to_id, relation, created_at)
        VALUES (?, ?, ?, ?)
      `)
      .run(fromId, toId, relation, Date.now());
  }

  private removeEdgeFromDb(fromId: string, toId: string, relation: string): void {
    if (!this.db) return;
    this.db
      .prepare('DELETE FROM memory_edges WHERE from_id = ? AND to_id = ? AND relation = ?')
      .run(fromId, toId, relation);
  }

  private removeNodeFromDb(id: string): void {
    if (!this.db) return;
    this.db
      .prepare('DELETE FROM memory_edges WHERE from_id = ? OR to_id = ?')
      .run(id, id);
  }

  // ============================================================================
  // Graph operations
  // ============================================================================

  /**
   * Add a directional relationship edge.
   * relation examples: 'caused', 'related', 'derived', 'contradicts'
   */
  addEdge(fromId: string, toId: string, relation = 'related'): void {
    this.addToIndex(fromId, toId, relation, new Date());
    this.persistEdge(fromId, toId, relation);
  }

  /**
   * Get all memory IDs related to the given memory, up to depth hops away.
   * Default depth = 1 (direct neighbours only).
   * Returns IDs sorted nearest-first.
   */
  getRelated(memoryId: string, depth = 1): string[] {
    const visited = new Set<string>();
    const queue: Array<{ id: string; d: number }> = [{ id: memoryId, d: 0 }];
    visited.add(memoryId);

    while (queue.length > 0) {
      const { id, d } = queue.shift()!;
      if (d >= depth) continue;

      const outgoing = this.adj.get(id) ?? new Set();
      const incoming = this.radj.get(id) ?? new Set();

      for (const neighbour of [...outgoing, ...incoming]) {
        if (!visited.has(neighbour)) {
          visited.add(neighbour);
          queue.push({ id: neighbour, d: d + 1 });
        }
      }
    }

    visited.delete(memoryId);
    return [...visited];
  }

  /**
   * BFS shortest path between two memory IDs.
   * Returns the path as an array of IDs (inclusive of start and end).
   * Returns [] if no path exists.
   */
  findPath(fromId: string, toId: string): string[] {
    if (fromId === toId) return [fromId];

    const parent = new Map<string, string>();
    const queue: string[] = [fromId];
    parent.set(fromId, '');

    while (queue.length > 0) {
      const current = queue.shift()!;
      const neighbours = [
        ...(this.adj.get(current) ?? new Set()),
        ...(this.radj.get(current) ?? new Set()),
      ];

      for (const n of neighbours) {
        if (parent.has(n)) continue;
        parent.set(n, current);
        if (n === toId) {
          // Reconstruct path
          const path: string[] = [];
          let node: string = toId;
          while (node !== '') {
            path.unshift(node);
            node = parent.get(node) ?? '';
          }
          return path;
        }
        queue.push(n);
      }
    }

    return []; // no path
  }

  /**
   * Get all edges originating from a memory.
   */
  getEdges(fromId: string): MemoryEdge[] {
    const result: MemoryEdge[] = [];
    for (const [, edge] of this.edges) {
      if (edge.fromId === fromId) result.push(edge);
    }
    return result;
  }

  /**
   * Remove a single edge.
   */
  removeEdge(fromId: string, toId: string, relation = 'related'): void {
    const key = this.edgeKey(fromId, toId, relation);
    this.edges.delete(key);
    this.adj.get(fromId)?.delete(toId);
    this.radj.get(toId)?.delete(fromId);
    this.removeEdgeFromDb(fromId, toId, relation);
  }

  /**
   * Remove all edges connected to a memory (called when a memory is deleted).
   */
  removeNode(id: string): void {
    // Remove outgoing
    const outgoing = this.adj.get(id) ?? new Set();
    for (const toId of outgoing) {
      this.radj.get(toId)?.delete(id);
    }
    this.adj.delete(id);

    // Remove incoming
    const incoming = this.radj.get(id) ?? new Set();
    for (const fromId of incoming) {
      this.adj.get(fromId)?.delete(id);
    }
    this.radj.delete(id);

    // Clean edge metadata
    for (const [key, edge] of this.edges) {
      if (edge.fromId === id || edge.toId === id) this.edges.delete(key);
    }

    this.removeNodeFromDb(id);
  }

  getNodeCount(): number {
    return this.adj.size + this.radj.size;
  }

  getEdgeCount(): number {
    return this.edges.size;
  }

  // ============================================================================
  // Private helpers
  // ============================================================================

  private addToIndex(fromId: string, toId: string, relation: string, createdAt: Date): void {
    if (!this.adj.has(fromId)) this.adj.set(fromId, new Set());
    if (!this.radj.has(toId)) this.radj.set(toId, new Set());

    this.adj.get(fromId)!.add(toId);
    this.radj.get(toId)!.add(fromId);

    const key = this.edgeKey(fromId, toId, relation);
    this.edges.set(key, { fromId, toId, relation, createdAt });
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createMemoryGraph(): MemoryGraph {
  return new MemoryGraph();
}
