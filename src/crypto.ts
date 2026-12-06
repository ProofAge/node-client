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

/**
 * Bytes as this realm's Uint8Array. Strings are UTF-8. Any typed array or DataView (a Node
 * `Buffer`, one from another realm such as a Jest or `vm` context, a Uint16Array) is read as its
 * underlying bytes, which is what node:crypto did; @noble/hashes itself accepts only Uint8Array.
 */
export function toBytes(input: string | ArrayBufferView | ArrayBuffer): Uint8Array {
  if (typeof input === 'string') {
    return utf8ToBytes(input);
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (isArrayBuffer(input)) {
    return new Uint8Array(input);
  }
  throw new TypeError(`expected a string, a Uint8Array or an ArrayBuffer, got ${describe(input)}`);
}

function isArrayBuffer(value: unknown): value is ArrayBuffer {
  const tag = Object.prototype.toString.call(value);
  return tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]';
}

function describe(value: unknown): string {
  return value === null ? 'null' : typeof value === 'object' ? Object.prototype.toString.call(value).slice(8, -1) : typeof value;
}

/** Lowercase hex HMAC-SHA256 of `message` (a string is taken as UTF-8). */
export function hmacSha256Hex(key: string | ArrayBufferView, message: string | ArrayBufferView): string {
  return bytesToHex(hmac(sha256, toBytes(key), toBytes(message)));
}

/** Lowercase hex SHA-256 of `input` (a string is taken as UTF-8). */
export function sha256HexOf(input: string | ArrayBufferView | ArrayBuffer): string {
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

/**
 * A random UUID v4 from the runtime's Web Crypto (global on Node 19+, Deno, Bun, Workers, Edge).
 * Test environments such as older jsdom have `getRandomValues` without `randomUUID`.
 */
export function randomUuid(): string {
  const webCrypto = globalThis.crypto;
  if (typeof webCrypto?.randomUUID === 'function') {
    return webCrypto.randomUUID();
  }
  const bytes = webCrypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
