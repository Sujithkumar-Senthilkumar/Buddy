/**
 * Buddy Federation — WebSocket Transport (Phase 13)
 *
 * Real WebSocket transport adapter used by the FederationHub.
 * Implements the AgentTransport interface that the federation package's
 * RoutingService.sendToNode() expects:
 *
 *   send(address, message)   — send to host:port (connects lazily)
 *   listen(port, host)       — start inbound WebSocket server
 *   onMessage(handler)       — register inbound message handler
 *   close()                  — tear down server + all connections
 *
 * address format: "host:port"   (no ws:// prefix — matches resolveAddress()
 *                                in plugin.js which strips the protocol)
 *
 * The plugin.js's `loadFederationTransport` tries to load `agentic-flow`
 * (not installed) and falls back to an in-process noop. BuddyWsTransport
 * replaces that entirely: it is injected directly into the RoutingService
 * `sendToNode` closure inside federation-hub.ts.
 */

import { EventEmitter } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import type { AgentWireMessage } from './types.js';

// ============================================================================
// Transport
// ============================================================================

export class BuddyWsTransport extends EventEmitter {
  /** Active outbound connections, keyed by "host:port". */
  private readonly outbound = new Map<string, WebSocket>();

  /** Inbound WebSocket server (null if listen() not called). */
  private wss: WebSocketServer | null = null;

  /** Registered inbound message handler. */
  private inboundHandler: ((address: string, msg: AgentWireMessage) => void) | null = null;

  /** Port this transport is listening on (set after listen()). */
  private listenPort: number | null = null;

  // --------------------------------------------------------------------------
  // Public API (matches AgentTransport duck-type interface)
  // --------------------------------------------------------------------------

  /**
   * Start accepting inbound WebSocket connections on the given port.
   * Idempotent — calling listen() twice is a no-op on the same port.
   */
  async listen(port: number, host = '0.0.0.0'): Promise<void> {
    if (this.wss) return; // already listening

    await new Promise<void>((resolve, reject) => {
      const wss = new WebSocketServer({ host, port });

      wss.on('listening', () => {
        this.wss = wss;
        this.listenPort = port;
        resolve();
      });

      wss.on('error', (err) => reject(err));

      wss.on('connection', (ws, req) => {
        const remoteAddr = this._remoteAddr(req);
        this._bindInboundSocket(ws, remoteAddr);
      });
    });
  }

  /**
   * Send an AgentWireMessage to address "host:port".
   * Opens a new outbound connection if one is not already open.
   */
  async send(address: string, message: AgentWireMessage): Promise<void> {
    let ws = this.outbound.get(address);

    if (!ws || ws.readyState !== WebSocket.OPEN) {
      ws = await this._connect(address);
    }

    await new Promise<void>((resolve, reject) => {
      // ws is guaranteed non-null here
      (ws as WebSocket).send(JSON.stringify(message), (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  /**
   * Register the single inbound message handler.
   * Called by the FederationHub after all inbound messages have been
   * verified and should be dispatched.
   */
  onMessage(handler: (address: string, msg: AgentWireMessage) => void): void {
    this.inboundHandler = handler;
  }

  /** Close the inbound server and all outbound connections. */
  async close(): Promise<void> {
    // Terminate all outbound connections
    for (const ws of this.outbound.values()) {
      ws.terminate();
    }
    this.outbound.clear();

    // Close the inbound server
    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
      this.wss = null;
      this.listenPort = null;
    }

    this.inboundHandler = null;
  }

  /** Port currently listened on, or null if not listening. */
  getListenPort(): number | null {
    return this.listenPort;
  }

  // --------------------------------------------------------------------------
  // Internal helpers
  // --------------------------------------------------------------------------

  /** Open a new outbound WebSocket to "host:port" and register it. */
  private _connect(address: string): Promise<WebSocket> {
    return new Promise<WebSocket>((resolve, reject) => {
      const url = `ws://${address}`;
      const ws  = new WebSocket(url);

      const onOpen = () => {
        ws.off('error', onErr);
        // Bind inbound message reading on this outbound socket too
        // (responses from the remote peer come back on the same connection)
        this._bindInboundSocket(ws, address, /* outbound = */ true);
        resolve(ws);
      };

      const onErr = (err: Error) => {
        ws.off('open', onOpen);
        reject(new Error(`BuddyWsTransport: cannot connect to ${url}: ${err.message}`));
      };

      ws.once('open',  onOpen);
      ws.once('error', onErr);
    });
  }

  /** Attach message + close listeners to an accepted/outbound socket. */
  private _bindInboundSocket(
    ws: WebSocket,
    address: string,
    isOutbound = false,
  ): void {
    if (isOutbound) {
      this.outbound.set(address, ws);
    }

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as AgentWireMessage;
        this.inboundHandler?.(address, msg);
      } catch {
        // Ignore malformed messages — the federation layer logs rejections
      }
    });

    ws.on('close', () => {
      this.outbound.delete(address);
    });

    ws.on('error', () => {
      // Silently remove broken connections; the next send() will reconnect
      ws.terminate();
      this.outbound.delete(address);
    });
  }

  /** Extract "host:port" from an inbound HTTP upgrade request. */
  private _remoteAddr(req: { socket: { remoteAddress?: string; remotePort?: number } }): string {
    const host = req.socket.remoteAddress ?? 'unknown';
    const port = req.socket.remotePort ?? 0;
    // Strip IPv6 zone ID if present
    const cleanHost = host.startsWith('::ffff:') ? host.slice(7) : host;
    return `${cleanHost}:${port}`;
  }
}
