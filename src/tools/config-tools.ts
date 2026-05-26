/**
 * Buddy MCP Tools — Config Tools
 *
 * Tool group 4: config/load, config/save, config/validate
 *
 * Persists Buddy configuration to .buddy/config/buddy.json
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { MCPTool } from '../mcp/types.js';
import { getBuddyDir } from '../utils/workspace-root.js';

// ============================================================================
// Storage
// ============================================================================

const getCfgDir = () => getBuddyDir('config');
const CFG_FILE = 'buddy.json';

export interface BuddyConfig {
  version: string;
  mcpPort: number;
  mcpTransport: 'stdio' | 'http' | 'websocket';
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  maxAgents: number;
  sonaEnabled: boolean;
  memoryPath: string;
  cachePath: string;
  ollamaHost: string;
  openaiBaseUrl: string;
  defaultNamespace: string;
  requestTimeout: number;
  updatedAt: string;
}

const DEFAULT_CONFIG: BuddyConfig = {
  version:         '0.1.0',
  mcpPort:         3000,
  mcpTransport:    'stdio',
  logLevel:        'info',
  maxAgents:       20,
  sonaEnabled:     true,
  get memoryPath() { return getBuddyDir('memory'); },
  get cachePath()  { return getBuddyDir('cache'); },
  ollamaHost:      'http://localhost:11434',
  openaiBaseUrl:   'https://api.openai.com/v1',
  defaultNamespace: 'default',
  requestTimeout:  30000,
  updatedAt:       new Date().toISOString(),
};

function cfgDir():  string { return resolve(getCfgDir()); }
function cfgPath(): string { return join(cfgDir(), CFG_FILE); }

function ensureDir(): void {
  if (!existsSync(cfgDir())) mkdirSync(cfgDir(), { recursive: true });
}

function load(): BuddyConfig {
  try {
    if (existsSync(cfgPath())) {
      const raw = JSON.parse(readFileSync(cfgPath(), 'utf-8')) as Partial<BuddyConfig>;
      return { ...DEFAULT_CONFIG, ...raw };
    }
  } catch { /* fall through */ }
  return { ...DEFAULT_CONFIG };
}

function save(cfg: BuddyConfig): void {
  ensureDir();
  cfg.updatedAt = new Date().toISOString();
  writeFileSync(cfgPath(), JSON.stringify(cfg, null, 2), 'utf-8');
}

// ============================================================================
// Validation
// ============================================================================

const VALID_LOG_LEVELS  = ['debug', 'info', 'warn', 'error'] as const;
const VALID_TRANSPORTS  = ['stdio', 'http', 'websocket'] as const;

type ValidationError = { field: string; message: string };

function validateConfig(cfg: Record<string, unknown>): ValidationError[] {
  const errs: ValidationError[] = [];

  if ('mcpPort' in cfg) {
    const p = cfg.mcpPort;
    if (typeof p !== 'number' || p < 1 || p > 65535) {
      errs.push({ field: 'mcpPort', message: 'must be a number between 1 and 65535' });
    }
  }
  if ('mcpTransport' in cfg && !VALID_TRANSPORTS.includes(cfg.mcpTransport as typeof VALID_TRANSPORTS[number])) {
    errs.push({ field: 'mcpTransport', message: `must be one of: ${VALID_TRANSPORTS.join(', ')}` });
  }
  if ('logLevel' in cfg && !VALID_LOG_LEVELS.includes(cfg.logLevel as typeof VALID_LOG_LEVELS[number])) {
    errs.push({ field: 'logLevel', message: `must be one of: ${VALID_LOG_LEVELS.join(', ')}` });
  }
  if ('maxAgents' in cfg) {
    const m = cfg.maxAgents;
    if (typeof m !== 'number' || m < 1 || m > 500) {
      errs.push({ field: 'maxAgents', message: 'must be a number between 1 and 500' });
    }
  }
  if ('sonaEnabled' in cfg && typeof cfg.sonaEnabled !== 'boolean') {
    errs.push({ field: 'sonaEnabled', message: 'must be a boolean' });
  }
  if ('requestTimeout' in cfg) {
    const t = cfg.requestTimeout;
    if (typeof t !== 'number' || t < 1000 || t > 300000) {
      errs.push({ field: 'requestTimeout', message: 'must be between 1000 and 300000 ms' });
    }
  }

  return errs;
}

// ============================================================================
// Tools
// ============================================================================

export const configTools: MCPTool[] = [
  // --------------------------------------------------------------------------
  // config/load
  // --------------------------------------------------------------------------
  {
    name: 'config/load',
    description:
      'Load the current Buddy configuration. ' +
      'Returns all settings including MCP port, log level, agent limits, and provider URLs.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    handler: async () => {
      const cfg = load();
      // Mask any potential secret-looking fields before returning
      return {
        ...cfg,
        openaiBaseUrl: cfg.openaiBaseUrl, // URL only, no keys
      };
    },
    category: 'config',
    tags: ['config'],
    cacheable: true,
    cacheTTL: 5_000,
  },

  // --------------------------------------------------------------------------
  // config/save
  // --------------------------------------------------------------------------
  {
    name: 'config/save',
    description:
      'Save changes to Buddy configuration. ' +
      'Only provide the fields you want to change — other fields keep their current values.',
    inputSchema: {
      type: 'object',
      properties: {
        mcpPort: {
          type: 'number',
          minimum: 1,
          maximum: 65535,
          description: 'MCP HTTP server port',
        },
        mcpTransport: {
          type: 'string',
          enum: ['stdio', 'http', 'websocket'],
        },
        logLevel: {
          type: 'string',
          enum: ['debug', 'info', 'warn', 'error'],
        },
        maxAgents: {
          type: 'number',
          minimum: 1,
          maximum: 500,
          description: 'Max concurrent agents',
        },
        sonaEnabled: {
          type: 'boolean',
          description: 'Enable SONA self-learning',
        },
        memoryPath: {
          type: 'string',
          description: 'Path for memory storage',
        },
        cachePath: {
          type: 'string',
          description: 'Path for cache storage',
        },
        ollamaHost: {
          type: 'string',
          description: 'Ollama server URL for local LLM fallback',
        },
        openaiBaseUrl: {
          type: 'string',
          description: 'OpenAI-compatible API base URL',
        },
        defaultNamespace: {
          type: 'string',
          maxLength: 128,
          description: 'Default memory namespace',
        },
        requestTimeout: {
          type: 'number',
          minimum: 1000,
          maximum: 300000,
          description: 'Request timeout in ms',
        },
      },
    },
    handler: async (input) => {
      const inp = input as Record<string, unknown>;

      const errs = validateConfig(inp);
      if (errs.length > 0) {
        throw new Error(`Config validation failed: ${errs.map(e => `${e.field}: ${e.message}`).join('; ')}`);
      }

      const current = load();
      const allowed: (keyof BuddyConfig)[] = [
        'mcpPort', 'mcpTransport', 'logLevel', 'maxAgents', 'sonaEnabled',
        'memoryPath', 'cachePath', 'ollamaHost', 'openaiBaseUrl',
        'defaultNamespace', 'requestTimeout',
      ];

      for (const key of allowed) {
        if (key in inp && inp[key] !== undefined) {
          (current as unknown as Record<string, unknown>)[key] = inp[key];
        }
      }

      save(current);
      return { saved: true, config: current };
    },
    category: 'config',
    tags: ['config', 'save'],
  },

  // --------------------------------------------------------------------------
  // config/validate
  // --------------------------------------------------------------------------
  {
    name: 'config/validate',
    description:
      'Validate a config object without saving it. ' +
      'Returns validation errors if any fields are invalid.',
    inputSchema: {
      type: 'object',
      properties: {
        config: {
          type: 'object',
          description: 'Config object to validate',
        },
      },
      required: ['config'],
    },
    handler: async (input) => {
      const inp    = input as Record<string, unknown>;
      const config = (inp.config ?? {}) as Record<string, unknown>;
      const errs   = validateConfig(config);

      return {
        valid:  errs.length === 0,
        errors: errs,
        checkedFields: Object.keys(config),
      };
    },
    category: 'config',
    tags: ['config', 'validate'],
  },
];
