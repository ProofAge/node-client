import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

/**
 * The hashing the SDK needs, without `node:crypto` or `Buffer`, so the same build runs on Node,
 * Deno, Bun, Cloudflare Workers (no `nodejs_compat`) and Vercel's Edge runtime.
 *
 * SHA-256 and HMAC come from @noble/hashes, bundled into dist by tsup (it is ESM-only, and the
 * CommonJS build must not `require()` it). They are synchronous on purpose: Web Crypto would make
 * `verifyWebhookSignature()` async, and a caller who forgot `await` would accept every webhook.
 */

function toBytes(input: string | Uint8Array): Uint8Array {
  return typeof input === 'string' ? utf8ToBytes(input) : input;
}

/** Lowercase hex HMAC-SHA256 of `message` (a string is taken as UTF-8). */
export function hmacSha256Hex(key: string, message: string | Uint8Array): string {
  return bytesToHex(hmac(sha256, utf8ToBytes(key), toBytes(message)));
}

/** Lowercase hex SHA-256 of `input` (a string is taken as UTF-8). */
export function sha256HexOf(input: string | Uint8Array): string {
  return bytesToHex(sha256(toBytes(input)));
}

/**
 * Compares two strings in time that depends only on their lengths. The SDK compares hex digests
 * of a fixed length, so the length itself gives nothing away.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let difference = 0;
  for (let i = 0; i < a.length; i++) {
    difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return difference === 0;
}

/** A random UUID v4 from the runtime's Web Crypto (global on Node 19+, Deno, Bun, Workers, Edge). */
export function randomUuid(): string {
  return globalThis.crypto.randomUUID();
}
