#!/usr/bin/env npx tsx
/**
 * Buddy MCP Server — Entry Point
 *
 * Usage:
 *   npx tsx src/mcp/server-entry.ts                          # stdio (default)
 *   npx tsx src/mcp/server-entry.ts --transport http --port 3000
 *   npx tsx src/mcp/server-entry.ts --transport websocket --port 3001
 *   npx tsx src/mcp/server-entry.ts --log-level debug
 */

import { createMCPServer } from './server.js';
import { createConsoleLogger } from './types.js';
import type { TransportType, MCPServerConfig } from './types.js';
import { registerAllTools } from '../tools/index.js';

// ---------------------------------------------------------------------------
// Arg Parsing
// ---------------------------------------------------------------------------

const HELP = `
Buddy MCP Server

Usage:
  npx tsx src/mcp/server-entry.ts [options]

Options:
  --transport, -t  Transport type: stdio | http | websocket  (default: stdio)
  --host           Server host                               (default: localhost)
  --port, -p       Server port                               (default: 3000)
  --log-level      Log level: debug | info | warn | error    (default: info)
  --help, -h       Show this help message

Examples:
  npx tsx src/mcp/server-entry.ts                             # stdio (VS Code)
  npx tsx src/mcp/server-entry.ts --transport http --port 3000
  npx tsx src/mcp/server-entry.ts --transport websocket --port 3001
`.trim();

function parseArgs(): Partial<MCPServerConfig> {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    console.log(HELP);
    process.exit(0);
  }

  const opts: Partial<MCPServerConfig> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const next = args[i + 1];

    switch (arg) {
      case '--transport': case '-t':
        if (next && ['stdio', 'http', 'websocket'].includes(next)) {
          opts.transport = next as TransportType;
          i++;
        }
        break;
      case '--port': case '-p':
        if (next && !isNaN(Number(next))) { opts.port = Number(next); i++; }
        break;
      case '--host':
        if (next && !next.startsWith('-')) { opts.host = next; i++; }
        break;
      case '--log-level':
        if (next && ['debug', 'info', 'warn', 'error'].includes(next)) {
          opts.logLevel = next as MCPServerConfig['logLevel'];
          i++;
        }
        break;
    }
  }

  return opts;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const config = parseArgs();
  const logger = createConsoleLogger(config.logLevel ?? 'info');
  const server = createMCPServer(config, logger);

  // Register all Phase 2 tools
  const summary = registerAllTools(server);
  logger.info('Phase 2 tools registered', {
    total: summary.registered,
    groups: summary.groups,
    ...(summary.failed.length > 0 ? { failed: summary.failed } : {}),
  });

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal}, shutting down…`);
    await server.stop();
    process.exit(0);
  };

  process.on('SIGINT',  () => { void shutdown('SIGINT'); });
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception', { error: err.message, stack: err.stack });
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled rejection', { reason: String(reason) });
    process.exit(1);
  });

  await server.start();

  // For stdio, keep alive until stdin closes
  if (!config.transport || config.transport === 'stdio') {
    process.stdin.resume();
  }
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
