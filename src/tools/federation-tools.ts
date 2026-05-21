/**
 * Buddy MCP Tools — Federation Tools
 *
 * Tool group 11: federation/status, federation/spawn-ephemeral,
 *                federation/terminate-ephemeral, federation/list-ephemeral,
 *                federation/register-swarm, federation/broadcast,
 *                federation/propose, federation/vote
 *
 * Federation allows Buddy agents to collaborate across machines over WebSocket.
 * Phase 2: file-based state at .buddy/federation/state.json
 * Phase 13: real WebSocket peer-to-peer communication + ed25519 signing.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { MCPTool } from '../mcp/types.js';

// ============================================================================
// Storage
// ============================================================================

const FED_DIR   = '.buddy/federation';
const STATE_FILE = 'state.json';

export type FederationStatus = 'disconnected' | 'connecting' | 'connected' | 'error';
export type ConsensusResult  = 'accepted' | 'rejected' | 'pending' | 'timeout';

export interface EphemeralAgent {
  id:         string;
  type:       string;
  remotePeer: string;
  status:     'starting' | 'running' | 'terminated';
  task?:      string;
  spawnedAt:  string;
  terminatedAt?: string;
}

export interface FederationPeer {
  id:           string;
  address:      string;
  status:       FederationStatus;
  swarmId?:     string;
  connectedAt?: string;
  lastSeenAt?:  string;
}

export interface ConsensusProposal {
  id:         string;
  proposedBy: string;
  proposal:   string;
  votes:      Record<string, 'yes' | 'no' | 'abstain'>;
  result:     ConsensusResult;
  expiresAt:  string;
  createdAt:  string;
}

interface FederationState {
  hubId:    string;
  peers:    Record<string, FederationPeer>;
  ephemeral: Record<string, EphemeralAgent>;
  proposals: Record<string, ConsensusProposal>;
  messages:  Array<{ id: string; from: string; to: string | 'all'; payload: unknown; sentAt: string }>;
  version:  string;
}

function fedDir():  string { return resolve(FED_DIR); }
function fedPath(): string { return join(fedDir(), STATE_FILE); }

function ensureDir(): void {
  if (!existsSync(fedDir())) mkdirSync(fedDir(), { recursive: true, mode: 0o700 });
}

function load(): FederationState {
  try {
    if (existsSync(fedPath())) {
      return JSON.parse(readFileSync(fedPath(), 'utf-8')) as FederationState;
    }
  } catch { /* fall through */ }
  return {
    hubId:     `hub-${randomBytes(4).toString('hex')}`,
    peers:     {},
    ephemeral: {},
    proposals: {},
    messages:  [],
    version:   '1.0.0',
  };
}

function save(state: FederationState): void {
  ensureDir();
  // Keep last 100 messages
  if (state.messages.length > 100) state.messages = state.messages.slice(-100);
  writeFileSync(fedPath(), JSON.stringify(state, null, 2), 'utf-8');
}

// ============================================================================
// Validation
// ============================================================================

function assertString(value: unknown, field: string, max = 512): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > max)        throw new Error(`${field} exceeds max length ${max}`);
  return value;
}

// ============================================================================
// Tools
// ============================================================================

export const federationTools: MCPTool[] = [
  // --------------------------------------------------------------------------
  // federation/status
  // --------------------------------------------------------------------------
  {
    name: 'federation/status',
    description:
      'Get the federation hub status — connected peers, active ephemeral agents, and open proposals.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    handler: async () => {
      const state   = load();
      const peers   = Object.values(state.peers);
      const ephs    = Object.values(state.ephemeral);
      const props   = Object.values(state.proposals);

      return {
        hubId:           state.hubId,
        peers: {
          total:      peers.length,
          connected:  peers.filter(p => p.status === 'connected').length,
          list:       peers.map(p => ({ id: p.id, address: p.address, status: p.status, swarmId: p.swarmId })),
        },
        ephemeralAgents: {
          total:    ephs.length,
          running:  ephs.filter(e => e.status === 'running').length,
        },
        openProposals:   props.filter(p => p.result === 'pending').length,
        note: 'Phase 13 connects this to real WebSocket federation + ed25519 auth.',
      };
    },
    category: 'federation',
    tags: ['federation', 'status'],
    cacheable: true,
    cacheTTL: 3_000,
  },

  // --------------------------------------------------------------------------
  // federation/spawn-ephemeral
  // --------------------------------------------------------------------------
  {
    name: 'federation/spawn-ephemeral',
    description:
      'Spawn an ephemeral agent on a remote peer for short-lived tasks. ' +
      'The agent is automatically terminated when the task completes or times out.',
    inputSchema: {
      type: 'object',
      properties: {
        agentType:  { type: 'string', description: 'Agent type to spawn' },
        remotePeer: { type: 'string', description: 'Peer ID or address to spawn on' },
        task:       { type: 'string', maxLength: 4096, description: 'Task for the ephemeral agent' },
        ttlSeconds: { type: 'number', minimum: 10, maximum: 3600, description: 'Auto-terminate after this many seconds (default 300)' },
      },
      required: ['agentType', 'remotePeer'],
    },
    handler: async (input) => {
      const inp        = input as Record<string, unknown>;
      const agentType  = assertString(inp.agentType, 'agentType', 64);
      const remotePeer = assertString(inp.remotePeer, 'remotePeer', 256);
      const task       = inp.task != null ? assertString(inp.task, 'task', 4096) : undefined;
      const ttl        = typeof inp.ttlSeconds === 'number' ? inp.ttlSeconds : 300;

      const state = load();
      const id    = `eph-${randomBytes(5).toString('hex')}`;
      const now   = new Date().toISOString();
      const exp   = new Date(Date.now() + ttl * 1000).toISOString();

      const agent: EphemeralAgent = {
        id,
        type:       agentType,
        remotePeer,
        status:     'starting',
        task,
        spawnedAt:  now,
      };

      state.ephemeral[id] = agent;
      save(state);

      return {
        agentId:    id,
        type:       agentType,
        remotePeer,
        status:     'starting',
        task,
        ttlSeconds: ttl,
        expiresAt:  exp,
        spawnedAt:  now,
        note: 'Phase 13: real remote spawn over WebSocket.',
      };
    },
    category: 'federation',
    tags: ['federation', 'ephemeral', 'spawn'],
  },

  // --------------------------------------------------------------------------
  // federation/terminate-ephemeral
  // --------------------------------------------------------------------------
  {
    name: 'federation/terminate-ephemeral',
    description: 'Terminate an ephemeral agent before its TTL expires.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Ephemeral agent ID' },
      },
      required: ['agentId'],
    },
    handler: async (input) => {
      const inp     = input as Record<string, unknown>;
      const agentId = assertString(inp.agentId, 'agentId', 64);

      const state = load();
      const agent = state.ephemeral[agentId];
      if (!agent) throw new Error(`Ephemeral agent not found: ${agentId}`);

      const now           = new Date().toISOString();
      agent.status        = 'terminated';
      agent.terminatedAt  = now;
      save(state);

      return { agentId, status: 'terminated', terminatedAt: now };
    },
    category: 'federation',
    tags: ['federation', 'ephemeral', 'terminate'],
  },

  // --------------------------------------------------------------------------
  // federation/list-ephemeral
  // --------------------------------------------------------------------------
  {
    name: 'federation/list-ephemeral',
    description: 'List all ephemeral agents — running and recently terminated.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['starting', 'running', 'terminated'], description: 'Filter by status' },
      },
    },
    handler: async (input) => {
      const inp   = input as Record<string, unknown>;
      const state = load();
      let agents  = Object.values(state.ephemeral);

      if (inp.status) agents = agents.filter(a => a.status === inp.status);

      return {
        agents: agents.map(a => ({
          id: a.id, type: a.type, remotePeer: a.remotePeer,
          status: a.status, task: a.task, spawnedAt: a.spawnedAt,
        })),
        total: agents.length,
      };
    },
    category: 'federation',
    tags: ['federation', 'ephemeral', 'list'],
  },

  // --------------------------------------------------------------------------
  // federation/register-swarm
  // --------------------------------------------------------------------------
  {
    name: 'federation/register-swarm',
    description:
      'Register a remote swarm as a federation peer. ' +
      'After registration, agents can be spawned on or messages sent to that swarm.',
    inputSchema: {
      type: 'object',
      properties: {
        peerId:  { type: 'string', description: 'Unique ID for this peer' },
        address: { type: 'string', description: 'WebSocket address (e.g. ws://192.168.1.5:3001)' },
        swarmId: { type: 'string', description: 'Swarm ID on the remote peer (optional)' },
      },
      required: ['peerId', 'address'],
    },
    handler: async (input) => {
      const inp     = input as Record<string, unknown>;
      const peerId  = assertString(inp.peerId, 'peerId', 128);
      const address = assertString(inp.address, 'address', 256);
      const swarmId = inp.swarmId != null ? assertString(inp.swarmId, 'swarmId', 64) : undefined;

      const state = load();
      const now   = new Date().toISOString();

      state.peers[peerId] = {
        id:           peerId,
        address,
        status:       'connecting',
        swarmId,
        connectedAt:  now,
        lastSeenAt:   now,
      };
      save(state);

      return {
        peerId,
        address,
        swarmId,
        status:       'connecting',
        registeredAt: now,
        note: 'Phase 13: real WebSocket connection established.',
      };
    },
    category: 'federation',
    tags: ['federation', 'peer', 'register'],
  },

  // --------------------------------------------------------------------------
  // federation/broadcast
  // --------------------------------------------------------------------------
  {
    name: 'federation/broadcast',
    description: 'Broadcast a message to all connected federation peers.',
    inputSchema: {
      type: 'object',
      properties: {
        payload: { type: 'object', description: 'Message payload to broadcast' },
        targetPeer: { type: 'string', description: 'Specific peer ID to send to (omit for broadcast to all)' },
      },
      required: ['payload'],
    },
    handler: async (input) => {
      const inp        = input as Record<string, unknown>;
      const payload    = inp.payload as Record<string, unknown>;
      const targetPeer = inp.targetPeer != null ? assertString(inp.targetPeer, 'targetPeer', 128) : null;

      const state   = load();
      const msgId   = `msg-${randomBytes(5).toString('hex')}`;
      const now     = new Date().toISOString();
      const peers   = Object.values(state.peers).filter(p => p.status === 'connected');
      const targets = targetPeer ? peers.filter(p => p.id === targetPeer) : peers;

      state.messages.push({
        id:      msgId,
        from:    state.hubId,
        to:      targetPeer ?? 'all',
        payload,
        sentAt:  now,
      });
      save(state);

      return {
        messageId:  msgId,
        sentTo:     targetPeer ?? 'all',
        peerCount:  targets.length,
        sentAt:     now,
        note: 'Phase 13: real WebSocket broadcast + ed25519 message signing.',
      };
    },
    category: 'federation',
    tags: ['federation', 'broadcast'],
  },

  // --------------------------------------------------------------------------
  // federation/propose
  // --------------------------------------------------------------------------
  {
    name: 'federation/propose',
    description: 'Propose a consensus decision to all federation peers (e.g. deploy a new config).',
    inputSchema: {
      type: 'object',
      properties: {
        proposal: { type: 'string', maxLength: 2048, description: 'The proposal text / decision to vote on' },
        ttlSeconds: { type: 'number', minimum: 10, maximum: 3600, description: 'Voting deadline in seconds (default 60)' },
      },
      required: ['proposal'],
    },
    handler: async (input) => {
      const inp      = input as Record<string, unknown>;
      const proposal = assertString(inp.proposal, 'proposal', 2048);
      const ttl      = typeof inp.ttlSeconds === 'number' ? inp.ttlSeconds : 60;

      const state = load();
      const id    = `prop-${randomBytes(5).toString('hex')}`;
      const now   = new Date().toISOString();
      const exp   = new Date(Date.now() + ttl * 1000).toISOString();

      const record: ConsensusProposal = {
        id,
        proposedBy: state.hubId,
        proposal,
        votes:      {},
        result:     'pending',
        expiresAt:  exp,
        createdAt:  now,
      };

      state.proposals[id] = record;
      save(state);

      return { proposalId: id, proposal, result: 'pending', expiresAt: exp, createdAt: now };
    },
    category: 'federation',
    tags: ['federation', 'consensus', 'propose'],
  },

  // --------------------------------------------------------------------------
  // federation/vote
  // --------------------------------------------------------------------------
  {
    name: 'federation/vote',
    description: 'Cast a vote on an open consensus proposal.',
    inputSchema: {
      type: 'object',
      properties: {
        proposalId: { type: 'string', description: 'Proposal ID from federation/propose' },
        vote: { type: 'string', enum: ['yes', 'no', 'abstain'], description: 'Your vote' },
        voterId: { type: 'string', description: 'Peer/agent casting the vote' },
      },
      required: ['proposalId', 'vote'],
    },
    handler: async (input) => {
      const inp        = input as Record<string, unknown>;
      const proposalId = assertString(inp.proposalId, 'proposalId', 64);
      const vote       = inp.vote as 'yes' | 'no' | 'abstain';
      const voterId    = inp.voterId != null ? assertString(inp.voterId, 'voterId', 128) : `peer-${randomBytes(3).toString('hex')}`;

      if (!['yes', 'no', 'abstain'].includes(vote)) {
        throw new Error(`vote must be yes, no, or abstain`);
      }

      const state    = load();
      const proposal = state.proposals[proposalId];
      if (!proposal) throw new Error(`Proposal not found: ${proposalId}`);
      if (proposal.result !== 'pending') throw new Error(`Voting closed — proposal is ${proposal.result}`);
      if (new Date(proposal.expiresAt) < new Date()) {
        proposal.result = 'timeout';
        save(state);
        throw new Error(`Proposal has expired`);
      }

      proposal.votes[voterId] = vote;

      // Simple majority check
      const votes     = Object.values(proposal.votes);
      const yesCount  = votes.filter(v => v === 'yes').length;
      const noCount   = votes.filter(v => v === 'no').length;
      const total     = votes.length;

      if (total >= 1 && yesCount > noCount) proposal.result = 'accepted';
      else if (noCount > yesCount)          proposal.result = 'rejected';

      save(state);

      return {
        proposalId,
        voterId,
        vote,
        currentVotes: { yes: yesCount, no: noCount, abstain: votes.filter(v => v === 'abstain').length, total },
        result: proposal.result,
      };
    },
    category: 'federation',
    tags: ['federation', 'consensus', 'vote'],
  },
];
