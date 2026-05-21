/**
 * Buddy Swarm — Message Bus
 *
 * EventEmitter-based communication backbone between agents in a swarm.
 *
 * Features:
 *  - Per-agent message queues (FIFO, drained by receive())
 *  - Broadcast: one sender → all other registered agents
 *  - Topic pub/sub: agents subscribe to named topics
 *  - Stats: total messages sent, pending count, registered agent count
 */

import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import type { SwarmMessage, SwarmMessageType } from './types.js';

// ============================================================================
// MessageBus
// ============================================================================

export class MessageBus extends EventEmitter {
  /** Per-agent FIFO message queues. */
  private readonly queues = new Map<string, SwarmMessage[]>();
  /** Topic → set of subscribed agent IDs. */
  private readonly subscribers = new Map<string, Set<string>>();

  private totalMessages = 0;

  // --------------------------------------------------------------------------
  // Registration
  // --------------------------------------------------------------------------

  /** Register an agent so it can send and receive messages. */
  register(agentId: string): void {
    if (!this.queues.has(agentId)) {
      this.queues.set(agentId, []);
    }
  }

  /** Remove an agent's queue and topic subscriptions. */
  unregister(agentId: string): void {
    this.queues.delete(agentId);
    for (const set of this.subscribers.values()) {
      set.delete(agentId);
    }
  }

  // --------------------------------------------------------------------------
  // Point-to-point messaging
  // --------------------------------------------------------------------------

  /** Enqueue a message to a specific agent's queue. */
  send(message: SwarmMessage): void {
    const queue = this.queues.get(message.to);
    if (queue) {
      queue.push(message);
      this.totalMessages++;
      this.emit('message', message);
      this.emit(`message:${message.to}`, message);
    }
  }

  // --------------------------------------------------------------------------
  // Broadcast
  // --------------------------------------------------------------------------

  /**
   * Send a message to every registered agent except the sender.
   * Each recipient gets its own copy so independent drain is safe.
   */
  broadcast(from: string, type: SwarmMessageType, payload: unknown): void {
    const msg: SwarmMessage = {
      id: randomBytes(4).toString('hex'),
      from,
      to: 'broadcast',
      type,
      payload,
      timestamp: new Date(),
    };

    for (const agentId of this.queues.keys()) {
      if (agentId === from) continue;
      const queue = this.queues.get(agentId)!;
      queue.push({ ...msg });
    }

    this.totalMessages++;
    this.emit('broadcast', msg);
  }

  // --------------------------------------------------------------------------
  // Topic pub/sub
  // --------------------------------------------------------------------------

  /** Subscribe an agent to a topic. */
  subscribe(agentId: string, topic: string): void {
    let set = this.subscribers.get(topic);
    if (!set) {
      set = new Set();
      this.subscribers.set(topic, set);
    }
    set.add(agentId);
  }

  /** Unsubscribe an agent from a topic. */
  unsubscribe(agentId: string, topic: string): void {
    this.subscribers.get(topic)?.delete(agentId);
  }

  /**
   * Publish to a topic — all subscribers receive a direct message.
   * The message type is 'status'; the payload includes topic + data.
   */
  publish(from: string, topic: string, payload: unknown): void {
    const set = this.subscribers.get(topic);
    if (!set || set.size === 0) return;

    for (const agentId of set) {
      this.send({
        id: randomBytes(4).toString('hex'),
        from,
        to: agentId,
        type: 'status',
        payload: { topic, data: payload },
        timestamp: new Date(),
      });
    }
  }

  // --------------------------------------------------------------------------
  // Receive
  // --------------------------------------------------------------------------

  /**
   * Drain and return all pending messages for an agent.
   * Clears the queue so messages are not delivered twice.
   */
  receive(agentId: string): SwarmMessage[] {
    const queue = this.queues.get(agentId);
    if (!queue || queue.length === 0) return [];
    const messages = [...queue];
    queue.length = 0;
    return messages;
  }

  /** Read messages without clearing the queue. */
  peek(agentId: string): SwarmMessage[] {
    return [...(this.queues.get(agentId) ?? [])];
  }

  /** Discard all pending messages for an agent. */
  clear(agentId: string): void {
    const queue = this.queues.get(agentId);
    if (queue) queue.length = 0;
  }

  // --------------------------------------------------------------------------
  // Stats
  // --------------------------------------------------------------------------

  getStats(): {
    totalMessages: number;
    pendingMessages: number;
    registeredAgents: number;
    topics: number;
  } {
    let pending = 0;
    for (const q of this.queues.values()) pending += q.length;

    return {
      totalMessages:    this.totalMessages,
      pendingMessages:  pending,
      registeredAgents: this.queues.size,
      topics:           this.subscribers.size,
    };
  }
}

export function createMessageBus(): MessageBus {
  return new MessageBus();
}
