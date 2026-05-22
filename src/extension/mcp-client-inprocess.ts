/**
 * Buddy VS Code Extension — In-Process MCP Client
 *
 * Replaces MCPClient (child-process + JSON-RPC stdio) with a direct
 * function-call bridge. All MCP tool handlers are imported and invoked
 * inline in the extension host process.
 *
 * Benefits vs. child-process MCPClient:
 *   - Single process → single AgentManager/HybridBackend singleton
 *     → SPARC agents visible in dashboard immediately
 *     → Token counts accurate in dashboard
 *   - Single Electron runtime → one SQLite ABI (140) → no ABI mismatch
 *   - No spawn latency, no JSON-RPC serialization overhead
 *   - Simpler error propagation (real stack traces, not JSON-RPC error codes)
 */

import { EventEmitter } from 'events';
import type { OutputChannel } from 'vscode';
import type { MCPClientStatus } from './types.js';
import { getAllTools } from '../tools/index.js';
import type { MCPTool } from '../mcp/types.js';

// ============================================================================
// InProcessMCPClient
// ============================================================================

export class InProcessMCPClient extends EventEmitter {

  private _status: MCPClientStatus = 'stopped';
  private toolMap  = new Map<string, MCPTool>();
  private readonly logChannel?: OutputChannel;

  constructor(logChannel?: OutputChannel) {
    super();
    this.logChannel = logChannel;
  }

  // --------------------------------------------------------------------------
  // Status (same interface as MCPClient)
  // --------------------------------------------------------------------------

  get status(): MCPClientStatus { return this._status; }

  private setStatus(s: MCPClientStatus): void {
    this._status = s;
    this.emit('statusChanged', s);
  }

  private log(msg: string): void {
    this.logChannel?.appendLine(`[InProcess MCP] ${msg}`);
  }

  // --------------------------------------------------------------------------
  // Start / Stop
  // --------------------------------------------------------------------------

  async start(): Promise<void> {
    if (this._status === 'ready' || this._status === 'starting') return;

    this.setStatus('starting');
    this.log('Initialising in-process MCP tools…');

    try {
      const tools = getAllTools();
      this.toolMap.clear();
      for (const tool of tools) {
        this.toolMap.set(tool.name, tool);
      }
      this.log(`Registered ${this.toolMap.size} tools in-process.`);
      this.setStatus('ready');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Failed to initialise tools: ${msg}`);
      this.setStatus('error');
      throw err;
    }
  }

  async stop(): Promise<void> {
    this.toolMap.clear();
    this.setStatus('stopped');
    this.log('In-process MCP client stopped.');
  }

  // --------------------------------------------------------------------------
  // Tool call (replaces JSON-RPC round-trip)
  // --------------------------------------------------------------------------

  async tool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (this._status !== 'ready') {
      throw new Error(`MCP not ready (status: ${this._status})`);
    }

    const t = this.toolMap.get(name);
    if (!t) throw new Error(`Unknown MCP tool: ${name}`);

    try {
      return await t.handler(args);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`[ERROR] Tool execution failed { name: '${name}', error: "${msg}" }`);
      throw err;
    }
  }

  // --------------------------------------------------------------------------
  // Helpers (no-ops kept for interface compatibility with MCPClient consumers)
  // --------------------------------------------------------------------------

  /** No-op — there is no child process to restart. */
  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }
}
