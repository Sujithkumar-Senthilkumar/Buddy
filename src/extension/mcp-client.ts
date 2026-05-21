/**
 * Buddy VS Code Extension — MCP Client (Phase 14)
 *
 * Spawns the Buddy MCP server as a child process (stdio transport)
 * and exposes a JSON-RPC client over stdin/stdout.
 *
 * Usage:
 *   const client = new MCPClient({ serverPath, logChannel })
 *   await client.start()
 *   const result = await client.tool('agent/spawn', { agentType: 'coder' })
 *   await client.stop()
 */

import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import * as path from 'path';
import type { OutputChannel } from 'vscode';
import type { MCPClientConfig, MCPClientStatus } from './types.js';

// ============================================================================
// JSON-RPC types (minimal)
// ============================================================================

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

// ============================================================================
// MCPClient
// ============================================================================

export class MCPClient extends EventEmitter {
  private process: ChildProcess | null = null;
  private requestId = 0;
  private pending = new Map<number, {
    resolve: (value: unknown) => void;
    reject:  (reason: unknown) => void;
    timer:   ReturnType<typeof setTimeout>;
  }>();

  private _status: MCPClientStatus = 'stopped';
  private readonly callTimeoutMs: number;
  private readonly serverPath: string;
  private readonly logChannel?: OutputChannel;

  // Buffer for partial lines from stdout
  private stdoutBuffer = '';

  constructor(config: MCPClientConfig) {
    super();
    this.serverPath    = config.serverPath;
    this.callTimeoutMs = config.callTimeoutMs ?? 30_000;
    this.logChannel    = config.logChannel;
  }

  // --------------------------------------------------------------------------
  // Status
  // --------------------------------------------------------------------------

  get status(): MCPClientStatus { return this._status; }

  private setStatus(s: MCPClientStatus): void {
    this._status = s;
    this.emit('statusChanged', s);
  }

  // --------------------------------------------------------------------------
  // Start / Stop
  // --------------------------------------------------------------------------

  async start(): Promise<void> {
    if (this._status === 'ready' || this._status === 'starting') return;

    this.setStatus('starting');
    this.log(`Starting MCP server: ${this.serverPath}`);

    // Resolve tsx binary relative to node_modules
    const tsxBin = this.resolveTsxBin();

    this.process = spawn(tsxBin, [this.serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
      shell: false,
    });

    this.process.stdout!.setEncoding('utf8');
    this.process.stderr!.setEncoding('utf8');

    // Parse JSON-RPC responses from stdout line-by-line
    this.process.stdout!.on('data', (chunk: string) => {
      this.stdoutBuffer += chunk;
      const lines = this.stdoutBuffer.split('\n');
      // Keep the last (potentially incomplete) line in the buffer
      this.stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const response = JSON.parse(trimmed) as JsonRpcResponse;
          this.handleResponse(response);
        } catch {
          // Non-JSON output from server (startup messages, etc.) — ignore
          this.log(`[stdout] ${trimmed}`);
        }
      }
    });

    this.process.stderr!.on('data', (chunk: string) => {
      this.log(`[stderr] ${chunk.trim()}`);
    });

    this.process.on('exit', (code) => {
      this.log(`MCP server exited with code ${code}`);
      this.setStatus('stopped');
      this.rejectAll(new Error(`MCP server exited (code ${code})`));
    });

    this.process.on('error', (err) => {
      this.log(`MCP server process error: ${err.message}`);
      this.setStatus('error');
      this.rejectAll(err);
    });

    // Send MCP initialize handshake
    await this.call('initialize', {
      protocolVersion: '2024-11-05',
      clientInfo: { name: 'buddy-vscode', version: '0.1.0' },
      capabilities: {},
    });

    this.setStatus('ready');
    this.log('MCP server ready');
  }

  async stop(): Promise<void> {
    if (!this.process) return;
    this.log('Stopping MCP server');
    this.rejectAll(new Error('MCP client stopped'));
    this.process.kill('SIGTERM');
    this.process = null;
    this.stdoutBuffer = '';
    this.setStatus('stopped');
  }

  // --------------------------------------------------------------------------
  // JSON-RPC call
  // --------------------------------------------------------------------------

  async call(method: string, params?: unknown): Promise<unknown> {
    if (this._status === 'stopped' && method !== 'initialize') {
      throw new Error('MCP client is not running. Call start() first.');
    }
    if (!this.process?.stdin) {
      throw new Error('MCP server process stdin is not available.');
    }

    const id = ++this.requestId;
    const request: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      params: params as Record<string, unknown> | undefined,
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP call timeout: ${method} (${this.callTimeoutMs}ms)`));
      }, this.callTimeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.process!.stdin!.write(JSON.stringify(request) + '\n');
    });
  }

  /**
   * Convenience wrapper for `tools/call`.
   * Returns the tool result data directly.
   */
  async tool(name: string, args?: unknown): Promise<unknown> {
    const result = await this.call('tools/call', { name, arguments: args ?? {} });
    return result;
  }

  // --------------------------------------------------------------------------
  // Response Handling
  // --------------------------------------------------------------------------

  private handleResponse(response: JsonRpcResponse): void {
    if (response.id === null || response.id === undefined) {
      // Notification — emit as event
      this.emit('notification', response);
      return;
    }

    const pending = this.pending.get(response.id as number);
    if (!pending) return;

    clearTimeout(pending.timer);
    this.pending.delete(response.id as number);

    if (response.error) {
      pending.reject(new Error(`MCP error [${response.error.code}]: ${response.error.message}`));
    } else {
      pending.resolve(response.result);
    }
  }

  private rejectAll(error: Error): void {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.pending.clear();
  }

  // --------------------------------------------------------------------------
  // Helpers
  // --------------------------------------------------------------------------

  private resolveTsxBin(): string {
    // Try to find tsx in the repo's node_modules/.bin
    const serverDir = path.dirname(this.serverPath);
    // Walk up to find node_modules/.bin/tsx
    const candidates = [
      path.join(serverDir, '..', '..', 'node_modules', '.bin', 'tsx'),
      path.join(serverDir, '..', '..', '..', 'node_modules', '.bin', 'tsx'),
    ];
    for (const c of candidates) {
      try {
        require.resolve(c);
        return c;
      } catch {
        // not found at this path
      }
    }
    // Fall back to global tsx / npx tsx
    return process.platform === 'win32' ? 'npx.cmd' : 'npx';
  }

  private log(msg: string): void {
    if (this.logChannel) {
      this.logChannel.appendLine(`[Buddy MCP] ${msg}`);
    }
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createMCPClient(config: MCPClientConfig): MCPClient {
  return new MCPClient(config);
}
