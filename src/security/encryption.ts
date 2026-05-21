/**
 * Buddy Security — Encryption (Phase 10)
 *
 * AES-256-GCM symmetric encryption, SHA-256 hashing, secure token generation,
 * and Ed25519 asymmetric signing for federation agent identity.
 *
 * All operations use Node.js built-in 'node:crypto' — zero external dependencies.
 *
 * Mirrors Ruflo ADR-096 (encryption-at-rest) adapted for Buddy:
 *   - AES-256-GCM with random IV per encryption call
 *   - GCM auth tag ensures ciphertext integrity (detects tampering)
 *   - Ed25519 key pairs for Phase 13 Federation message signing
 *
 * Used in:
 *   - src/memory/          — optional at-rest encryption of memory records
 *   - src/federation/      — sign/verify inter-agent messages (Phase 13)
 *   - src/mcp/session-manager.ts — sign session tokens
 */

import crypto from 'node:crypto';
import type { EncryptedData, KeyPair } from './types.js';

// ============================================================================
// Constants
// ============================================================================

const ALGORITHM   = 'aes-256-gcm';
const KEY_BYTES   = 32;   // 256 bits
const IV_BYTES    = 12;   // 96-bit IV — recommended for GCM
const TAG_BYTES   = 16;   // 128-bit auth tag — maximum GCM strength
const SCHEMA_VER  = 1;

// ============================================================================
// Encryption
// ============================================================================

export class Encryption {
  /**
   * Generate a new cryptographically secure AES-256 key.
   * Returns a 64-character hex string (32 bytes).
   */
  generateKey(): string {
    return crypto.randomBytes(KEY_BYTES).toString('hex');
  }

  /**
   * Encrypt `data` with AES-256-GCM using a random IV.
   *
   * @param data Plaintext UTF-8 string
   * @param key  64-char hex key from generateKey()
   * @returns    EncryptedData — safe to JSON-stringify and store
   */
  encrypt(data: string, key: string): EncryptedData {
    const keyBuf = this.parseKey(key);
    const iv     = crypto.randomBytes(IV_BYTES);

    const cipher = crypto.createCipheriv(ALGORITHM, keyBuf, iv, {
      authTagLength: TAG_BYTES,
    });

    const ciphertext = Buffer.concat([
      cipher.update(data, 'utf8'),
      cipher.final(),
    ]);

    return {
      iv:      iv.toString('hex'),
      tag:     cipher.getAuthTag().toString('hex'),
      data:    ciphertext.toString('hex'),
      version: SCHEMA_VER,
    };
  }

  /**
   * Decrypt an EncryptedData object produced by encrypt().
   *
   * Throws if the auth tag does not match (tampered ciphertext).
   *
   * @param encrypted EncryptedData from encrypt()
   * @param key       Same 64-char hex key used for encryption
   * @returns         Original plaintext string
   */
  decrypt(encrypted: EncryptedData, key: string): string {
    const keyBuf  = this.parseKey(key);
    const iv      = Buffer.from(encrypted.iv,   'hex');
    const tag     = Buffer.from(encrypted.tag,  'hex');
    const data    = Buffer.from(encrypted.data, 'hex');

    const decipher = crypto.createDecipheriv(ALGORITHM, keyBuf, iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(tag);

    const plaintext = Buffer.concat([
      decipher.update(data),
      decipher.final(),
    ]);

    return plaintext.toString('utf8');
  }

  /**
   * One-way SHA-256 hash.
   *
   * @param value The string to hash
   * @param salt  Optional salt prefix (improves resistance to rainbow tables)
   * @returns     64-char hex digest
   */
  hash(value: string, salt?: string): string {
    const input = salt ? `${salt}:${value}` : value;
    return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
  }

  /**
   * Constant-time equality check — use instead of `===` when comparing secrets
   * to prevent timing-based attacks.
   */
  secureCompare(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  }

  /**
   * Generate a cryptographically secure random token (hex).
   *
   * @param byteLength Number of random bytes. Output hex string = 2× byteLength.
   *   Default: 32 → 64-char hex token.
   */
  generateToken(byteLength = 32): string {
    return crypto.randomBytes(byteLength).toString('hex');
  }

  /**
   * Generate a URL-safe random token (base64url, no padding).
   *
   * @param byteLength Default: 32
   */
  generateUrlSafeToken(byteLength = 32): string {
    return crypto.randomBytes(byteLength).toString('base64url');
  }

  /**
   * Generate an Ed25519 key pair for federation agent identity.
   * Keys are DER-encoded and returned as hex strings.
   *
   * The private key must be stored securely (e.g. .buddy/federation/identity.json,
   * mode 0600, excluded from git).
   */
  generateKeyPair(): KeyPair {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    return {
      publicKey:  publicKey.export({ type: 'spki',  format: 'der' }).toString('hex'),
      privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex'),
    };
  }

  /**
   * Sign `data` with an Ed25519 private key.
   *
   * @param data       UTF-8 string to sign
   * @param privateKey Hex-encoded DER private key from generateKeyPair()
   * @returns          Hex-encoded Ed25519 signature
   */
  sign(data: string, privateKey: string): string {
    const privKey = crypto.createPrivateKey({
      key:    Buffer.from(privateKey, 'hex'),
      format: 'der',
      type:   'pkcs8',
    });
    return crypto.sign(null, Buffer.from(data, 'utf8'), privKey).toString('hex');
  }

  /**
   * Verify an Ed25519 signature produced by sign().
   *
   * @param data      Original data string
   * @param signature Hex-encoded signature from sign()
   * @param publicKey Hex-encoded DER public key from generateKeyPair()
   * @returns         true if and only if the signature is valid
   */
  verify(data: string, signature: string, publicKey: string): boolean {
    try {
      const pubKey = crypto.createPublicKey({
        key:    Buffer.from(publicKey, 'hex'),
        format: 'der',
        type:   'spki',
      });
      return crypto.verify(
        null,
        Buffer.from(data, 'utf8'),
        pubKey,
        Buffer.from(signature, 'hex'),
      );
    } catch {
      return false;
    }
  }

  // ----------------------------------------------------------------------------
  // Private
  // ----------------------------------------------------------------------------

  private parseKey(hex: string): Buffer {
    const buf = Buffer.from(hex, 'hex');
    if (buf.length !== KEY_BYTES) {
      throw new Error(
        `Encryption key must be ${KEY_BYTES * 2} hex chars (${KEY_BYTES} bytes), got ${buf.length} bytes`,
      );
    }
    return buf;
  }
}

// ============================================================================
// Singleton
// ============================================================================

let _instance: Encryption | null = null;

/** Return the shared Encryption singleton. */
export function getEncryption(): Encryption {
  if (!_instance) _instance = new Encryption();
  return _instance;
}

/** Create a new independent Encryption instance. */
export function createEncryption(): Encryption {
  return new Encryption();
}
