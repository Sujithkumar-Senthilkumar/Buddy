/**
 * Buddy MCP — Transport Index
 *
 * Factory that creates the right transport based on type.
 */

import type { ILogger, MCPServerConfig } from '../types.js';
import { StdioTransport } from './stdio.js';
import { HttpTransport } from './http.js';
import { WebSocketTransport } from './websocket.js';

export { StdioTransport } from './stdio.js';
export { HttpTransport } from './http.js';
export { WebSocketTransport } from './websocket.js';

export function createTransport(
  config: MCPServerConfig,
  logger: ILogger
): StdioTransport | HttpTransport | WebSocketTransport {
  switch (config.transport) {
    case 'stdio':
      return new StdioTransport(logger);

    case 'http':
      return new HttpTransport(logger, {
        host: config.host,
        port: config.port,
        corsEnabled: true,
      });

    case 'websocket':
      return new WebSocketTransport(logger, {
        host: config.host,
        port: config.port,
      });

    default:
      throw new Error(`Unknown transport type: ${String(config.transport)}`);
  }
}
