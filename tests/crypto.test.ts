import { createHash, createHmac, randomBytes } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { constantTimeEqual, hmacSha256Hex, randomUuid, sha256HexOf } from '../src/crypto.js';

/**
 * The SDK signs with @noble/hashes so it runs without node:crypto. These cross-check it against
 * node:crypto, the implementation every earlier release used, over inputs of every size around
 * the 64-byte block boundaries, multi-byte UTF-8, and binary files.
 */
describe('crypto matches node:crypto', () => {
  const lengths = [0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 1024 * 1024 + 3];

  it.each(lengths)('SHA-256 of %i random bytes', (length) => {
    const bytes = new Uint8Array(randomBytes(length));
    expect(sha256HexOf(bytes)).toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it.each(lengths)('HMAC-SHA256 of a %i-character message', (length) => {
    const message = randomBytes(length).toString('base64').slice(0, length);
    const key = randomBytes(24).toString('hex');
    expect(hmacSha256Hex(key, message)).toBe(createHmac('sha256', key).update(message, 'utf8').digest('hex'));
  });

  it.each([0, 1, 32, 64, 65, 200])('HMAC-SHA256 with a %i-character key (keys over 64 bytes are hashed first)', (keyLength) => {
    const key = 'k'.repeat(keyLength);
    expect(hmacSha256Hex(key, 'POST/v1/verifications{}')).toBe(createHmac('sha256', key).update('POST/v1/verifications{}').digest('hex'));
  });

  it('takes strings as UTF-8, as the server does', () => {
    const message = '1795049078.POST/v1/verifications{"name":"Zoë 日本 🙂"}';
    expect(hmacSha256Hex('sk_ключ', message)).toBe(createHmac('sha256', 'sk_ключ').update(message, 'utf8').digest('hex'));
    expect(sha256HexOf(message)).toBe(createHash('sha256').update(message, 'utf8').digest('hex'));
  });
});

describe('constantTimeEqual', () => {
  it('is true only for identical strings', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('', '')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'ab')).toBe(false);
    expect(constantTimeEqual('a'.repeat(64), `${'a'.repeat(63)}b`)).toBe(false);
  });
});

describe('randomUuid', () => {
  it('returns distinct UUID v4 values', () => {
    const a = randomUuid();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(randomUuid()).not.toBe(a);
  });
});

describe('byte inputs node:crypto accepted', () => {
  it('reads a Buffer from another realm (Jest, vm) as its bytes', () => {
    const foreign = runInNewContext('new Uint8Array([104, 105])') as Uint8Array;
    expect(foreign instanceof Uint8Array).toBe(false);
    expect(sha256HexOf(foreign)).toBe(createHash('sha256').update('hi').digest('hex'));
  });

  it('reads any typed array, DataView or ArrayBuffer as its underlying bytes, offsets included', () => {
    const bytes = new Uint8Array(randomBytes(40));
    const expected = createHash('sha256').update(bytes.subarray(8, 32)).digest('hex');
    expect(sha256HexOf(bytes.subarray(8, 32))).toBe(expected);
    expect(sha256HexOf(new Uint16Array(bytes.buffer, 8, 12))).toBe(expected);
    expect(sha256HexOf(new DataView(bytes.buffer, 8, 24))).toBe(expected);
    expect(sha256HexOf(bytes.slice(8, 32).buffer)).toBe(expected);
  });

  it('takes a byte secret as node:crypto did', () => {
    const key = Buffer.from('sk_bytes');
    expect(hmacSha256Hex(key, 'm')).toBe(createHmac('sha256', key).update('m').digest('hex'));
  });

  it('refuses what is not bytes instead of hashing nothing', () => {
    expect(() => sha256HexOf(undefined as never)).toThrow(TypeError);
    expect(() => sha256HexOf({ type: 'Buffer', data: [1] } as never)).toThrow(TypeError);
  });
});

describe('randomUuid without crypto.randomUUID', () => {
  it('builds a v4 UUID from getRandomValues', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => real.getRandomValues(a) });
    try {
      expect(randomUuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
