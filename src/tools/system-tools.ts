/**
 * Buddy MCP Tools — System Tools
 *
 * Tool group 7: system/status, system/metrics, system/health, system/info
 *
 * NOTE: system/info, system/health, system/metrics are already registered
 * as built-ins in MCPServer. This file adds system/status (full OS + system view)
 * and re-exports consistent tool definitions so getAllTools() can include them
 * without duplicating the built-in registrations.
 *
 * The index.ts registers ONLY system/status from this file.
 * The other three are handled by MCPServer.registerBuiltinTools().
 */

import { cpus, freemem, totalmem, uptime } from 'node:os';
import type { MCPTool } from '../mcp/types.js';

// ============================================================================
// Tools
// ============================================================================

export const systemTools: MCPTool[] = [
  // --------------------------------------------------------------------------
  // system/status
  // --------------------------------------------------------------------------
  {
    name: 'system/status',
    description:
      'Get full Buddy system status including Node.js runtime, OS resources, ' +
      'memory usage, CPU info, and overall health summary.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    handler: async () => {
      const mem     = process.memoryUsage();
      const osFree  = freemem();
      const osTotal = totalmem();
      const cpu     = cpus();

      return {
        status: 'ok',
        buddy: {
          version:   '0.1.0',
          phase:     'Phase 2 — MCP Tools',
          startedAt: new Date().toISOString(),
        },
        runtime: {
          node:     process.version,
          platform: process.platform,
          arch:     process.arch,
          pid:      process.pid,
          uptime:   Math.floor(process.uptime()),
        },
        memory: {
          heapUsedMB:  Math.round(mem.heapUsed  / 1024 / 1024),
          heapTotalMB: Math.round(mem.heapTotal / 1024 / 1024),
          rssMB:       Math.round(mem.rss       / 1024 / 1024),
          externalMB:  Math.round(mem.external  / 1024 / 1024),
          osFreeMB:    Math.round(osFree  / 1024 / 1024),
          osTotalMB:   Math.round(osTotal / 1024 / 1024),
        },
        cpu: {
          model:   cpu[0]?.model ?? 'unknown',
          cores:   cpu.length,
          osUptime: Math.floor(uptime()),
        },
      };
    },
    category: 'system',
    tags: ['system', 'status'],
    cacheable: true,
    cacheTTL: 3_000,
  },
];
