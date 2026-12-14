import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProofAgeClient } from '../src/client.js';
import { ProofAgeError, RateLimitError } from '../src/errors.js';

/**
 * X-Timestamp and Idempotency-Key. The API accepts a timestamped request once, so every attempt,
 * retries included, is stamped and signed anew; a create call carries an Idempotency-Key that
 * stays the same across its own attempts, which is what makes it safe to retry.
 */
const baseConfig = { apiKey: 'pk', secretKey: 'sk', baseUrl: 'https://api.test.com', retryAttempts: 3, retryDelay: 1, clock: ticking() };
// The shared clock ticks a second per read, so a re-attempt never has to wait for a new second in real time.

const created = () => new Response(JSON.stringify({ id: 'ver_1' }), { status: 201 });
const failure = (status: number, body: unknown = { message: 'x' }, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

function headersOf(spy: ReturnType<typeof vi.fn>, index: number): Record<string, string> {
  return (spy.mock.calls[index] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
}

/** A clock that advances one second per read, so two attempts never share a timestamp. */
function ticking(startSeconds = 1795049078): () => number {
  let now = startSeconds * 1000 - 1000;
  return () => (now += 1000);
}

function networkError(code: string): TypeError {
  return Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('X-Timestamp', () => {
  it('is sent on every request and signed as {timestamp}.{legacy canonical}', async () => {
    const spy = vi.fn(async () => new Response(JSON.stringify({ id: 'ws' }), { status: 200 }));
    vi.stubGlobal('fetch', spy);

    await new ProofAgeClient({ ...baseConfig, clock: () => 1795049078999 }).workspace().get();

    const headers = headersOf(spy, 0);
    expect(headers['X-Timestamp']).toBe('1795049078');
    expect(headers['X-HMAC-Signature']).toBe(
      createHmac('sha256', 'sk').update('1795049078.GET/v1/workspace', 'utf8').digest('hex'),
    );
  });

  it('uses the current time by default, in whole seconds', async () => {
    const spy = vi.fn(async () => new Response(JSON.stringify({ id: 'ws' }), { status: 200 }));
    vi.stubGlobal('fetch', spy);

    const before = Math.floor(Date.now() / 1000);
    await new ProofAgeClient({ ...baseConfig, clock: undefined }).workspace().get();

    const sent = headersOf(spy, 0)['X-Timestamp']!;
    expect(sent).toMatch(/^\d{10}$/);
    expect(Number(sent)).toBeGreaterThanOrEqual(before);
    expect(Number(sent)).toBeLessThanOrEqual(before + 2);
  });

  it('stamps and signs a retried request again on every attempt', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(failure(503))
      .mockResolvedValueOnce(failure(503))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'ws' }), { status: 200 }));
    vi.stubGlobal('fetch', spy);

    await new ProofAgeClient({ ...baseConfig, clock: ticking() }).workspace().get();

    const attempts = [0, 1, 2].map((i) => headersOf(spy, i));
    expect(attempts.map((h) => h['X-Timestamp'])).toEqual(['1795049078', '1795049079', '1795049080']);
    expect(new Set(attempts.map((h) => h['X-HMAC-Signature'])).size).toBe(3);
    for (const h of attempts) {
      expect(h['X-HMAC-Signature']).toBe(
        createHmac('sha256', 'sk').update(`${h['X-Timestamp']}.GET/v1/workspace`, 'utf8').digest('hex'),
      );
    }
  });

  it('signs a multipart upload with the timestamp and re-signs its retry', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(failure(429, { error: { code: 'RATE_LIMIT' } }, { 'Retry-After': '0' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', spy);

    await new ProofAgeClient({ ...baseConfig, clock: ticking() })
      .verifications('ver_1')
      .uploadMedia({ type: 'selfie', file: Buffer.from('bytes') });

    expect(spy).toHaveBeenCalledTimes(2);
    const [a, b] = [headersOf(spy, 0), headersOf(spy, 1)];
    expect(a['X-Timestamp']).toBe('1795049078');
    expect(Number(b['X-Timestamp'])).toBeGreaterThan(Number(a['X-Timestamp']));
    expect(a['X-HMAC-Signature']).not.toBe(b['X-HMAC-Signature']);
  });

  it('is sent on a download too', async () => {
    const spy = vi.fn(async () => new Response('bytes', { status: 200 }));
    vi.stubGlobal('fetch', spy);

    await new ProofAgeClient({ ...baseConfig, clock: () => 1795049078000 }).verifications('v').downloadMedia('m');

    expect(headersOf(spy, 0)['X-Timestamp']).toBe('1795049078');
  });
});

describe('Idempotency-Key', () => {
  it('is a UUID v4 on verifications.create and webhookSubscriptions.create, and nowhere else', async () => {
    const spy = vi.fn(async () => new Response(JSON.stringify({ id: 'x' }), { status: 200 }));
    vi.stubGlobal('fetch', spy);
    const client = new ProofAgeClient(baseConfig);

    await client.verifications().create({});
    await client.webhookSubscriptions().create({ url: 'https://example.com/hook' });
    await client.verifications('v').submit();
    await client.verifications('v').find('v');
    await client.workspace().get();
    await client.webhookSubscriptions().delete('id');

    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(headersOf(spy, 0)['Idempotency-Key']).toMatch(uuid);
    expect(headersOf(spy, 1)['Idempotency-Key']).toMatch(uuid);
    expect(headersOf(spy, 0)['Idempotency-Key']).not.toBe(headersOf(spy, 1)['Idempotency-Key']);
    for (const i of [2, 3, 4, 5]) {
      expect(headersOf(spy, i)).not.toHaveProperty('Idempotency-Key');
    }
  });

  it('is not part of the signature', async () => {
    const spy = vi.fn(async () => created());
    vi.stubGlobal('fetch', spy);

    await new ProofAgeClient({ ...baseConfig, clock: () => 1795049078000 })
      .verifications()
      .create({ external_id: 'u1' });

    const [, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(headersOf(spy, 0)['X-HMAC-Signature']).toBe(
      createHmac('sha256', 'sk').update(`1795049078.POST/v1/verifications${init.body as string}`, 'utf8').digest('hex'),
    );
  });

  it('honours a key the caller passes', async () => {
    const spy = vi.fn(async () => created());
    vi.stubGlobal('fetch', spy);
    const client = new ProofAgeClient(baseConfig);

    await client.verifications().create({}, { idempotencyKey: 'order-42' });
    await client.webhookSubscriptions().create({ url: 'https://example.com/hook' }, { idempotencyKey: 'sub-7' });

    expect(headersOf(spy, 0)['Idempotency-Key']).toBe('order-42');
    expect(headersOf(spy, 1)['Idempotency-Key']).toBe('sub-7');
  });

  it('refuses a key the API would refuse, before sending', async () => {
    const spy = vi.fn(async () => created());
    vi.stubGlobal('fetch', spy);
    const client = new ProofAgeClient(baseConfig);

    await expect(client.verifications().create({}, { idempotencyKey: '' })).rejects.toThrow(TypeError);
    await expect(client.verifications().create({}, { idempotencyKey: 'has space' })).rejects.toThrow(TypeError);
    await expect(client.verifications().create({}, { idempotencyKey: 'x'.repeat(256) })).rejects.toThrow(TypeError);
    expect(spy).not.toHaveBeenCalled();
  });

  it('stays the same across attempts while the timestamp and signature change', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(failure(503))
      .mockRejectedValueOnce(networkError('ECONNRESET'))
      .mockResolvedValueOnce(created());
    vi.stubGlobal('fetch', spy);

    const v = await new ProofAgeClient({ ...baseConfig, clock: ticking() }).verifications().create({ external_id: 'u' });

    expect(v?.id).toBe('ver_1');
    expect(spy).toHaveBeenCalledTimes(3);
    const attempts = [0, 1, 2].map((i) => headersOf(spy, i));
    expect(new Set(attempts.map((h) => h['Idempotency-Key'])).size).toBe(1);
    expect(new Set(attempts.map((h) => h['X-Timestamp'])).size).toBe(3);
    expect(new Set(attempts.map((h) => h['X-HMAC-Signature'])).size).toBe(3);
  });

  it('is retried on 408, 429 and 5xx like a GET', async () => {
    for (const status of [408, 429, 500, 502, 504]) {
      const spy = vi.fn().mockResolvedValueOnce(failure(status, { message: 'x' }, { 'Retry-After': '0' })).mockResolvedValueOnce(created());
      vi.stubGlobal('fetch', spy);
      await new ProofAgeClient(baseConfig).verifications().create({});
      expect(spy, `status ${status}`).toHaveBeenCalledTimes(2);
    }
  });

  it('retries a POST with a key on 503 while one without a key is not retried', async () => {
    const withKey = vi.fn().mockResolvedValueOnce(failure(503)).mockResolvedValueOnce(created());
    vi.stubGlobal('fetch', withKey);
    await new ProofAgeClient(baseConfig).verifications().create({});
    expect(withKey).toHaveBeenCalledTimes(2);

    const withoutKey = vi.fn(async () => failure(503));
    vi.stubGlobal('fetch', withoutKey);
    await expect(new ProofAgeClient(baseConfig).verifications('v').submit()).rejects.toThrow(ProofAgeError);
    expect(withoutKey).toHaveBeenCalledTimes(1);
  });

  it('waits out 409 IDEMPOTENCY_KEY_IN_PROGRESS on Retry-After and retries with the same key', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(
        failure(409, { error: { code: 'IDEMPOTENCY_KEY_IN_PROGRESS', message: 'busy' } }, { 'Retry-After': '0' }),
      )
      .mockResolvedValueOnce(created());
    vi.stubGlobal('fetch', spy);

    const v = await new ProofAgeClient({ ...baseConfig, clock: ticking() }).verifications().create({});

    expect(v?.id).toBe('ver_1');
    expect(spy).toHaveBeenCalledTimes(2);
    expect(headersOf(spy, 1)['Idempotency-Key']).toBe(headersOf(spy, 0)['Idempotency-Key']);
    expect(headersOf(spy, 1)['X-Timestamp']).not.toBe(headersOf(spy, 0)['X-Timestamp']);
  });

  it('does not retry IDEMPOTENCY_KEY_REUSED or other 4xx', async () => {
    for (const [status, code] of [
      [409, 'IDEMPOTENCY_KEY_REUSED'],
      [400, 'IDEMPOTENCY_KEY_INVALID'],
    ] as const) {
      const spy = vi.fn(async () => failure(status, { error: { code, message: 'no' } }));
      vi.stubGlobal('fetch', spy);
      const e = (await new ProofAgeClient(baseConfig).verifications().create({}).catch((x: unknown) => x)) as ProofAgeError;
      expect(e.code).toBe(code);
      expect(spy, code).toHaveBeenCalledTimes(1);
    }
  });

  it('gives up after retryAttempts on a persistent 5xx', async () => {
    const spy = vi.fn(async () => failure(503));
    vi.stubGlobal('fetch', spy);
    await expect(new ProofAgeClient(baseConfig).verifications().create({})).rejects.toThrow(ProofAgeError);
    expect(spy).toHaveBeenCalledTimes(3);
  });
});

describe('REPLAYED_REQUEST', () => {
  const replayed = () => failure(401, { error: { code: 'REPLAYED_REQUEST', message: 'replayed' } });

  it('is resent once with a new timestamp and signature, keeping the Idempotency-Key', async () => {
    const spy = vi.fn().mockResolvedValueOnce(replayed()).mockResolvedValueOnce(created());
    vi.stubGlobal('fetch', spy);

    // retryAttempts: 1 would not retry anything else
    const v = await new ProofAgeClient({ ...baseConfig, retryAttempts: 1, clock: ticking() }).verifications().create({});

    expect(v?.id).toBe('ver_1');
    expect(spy).toHaveBeenCalledTimes(2);
    const [a, b] = [headersOf(spy, 0), headersOf(spy, 1)];
    expect(b['X-Timestamp']).not.toBe(a['X-Timestamp']);
    expect(b['X-HMAC-Signature']).not.toBe(a['X-HMAC-Signature']);
    expect(b['Idempotency-Key']).toBe(a['Idempotency-Key']);
  });

  it('applies to a POST without a key too', async () => {
    const spy = vi.fn().mockResolvedValueOnce(replayed()).mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', spy);

    await new ProofAgeClient({ ...baseConfig, retryAttempts: 1, clock: ticking() }).verifications('v').submit();

    expect(spy).toHaveBeenCalledTimes(2);
    expect(headersOf(spy, 1)).not.toHaveProperty('Idempotency-Key');
  });

  it('throws a second REPLAYED_REQUEST', async () => {
    const spy = vi.fn(async () => replayed());
    vi.stubGlobal('fetch', spy);

    const e = (await new ProofAgeClient({ ...baseConfig, clock: ticking() })
      .verifications()
      .create({})
      .catch((x: unknown) => x)) as ProofAgeError;

    expect(e.code).toBe('REPLAYED_REQUEST');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('is never resent for a GET', async () => {
    const spy = vi.fn(async () => replayed());
    vi.stubGlobal('fetch', spy);

    await expect(new ProofAgeClient({ ...baseConfig, clock: ticking() }).workspace().get()).rejects.toThrow(ProofAgeError);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('clock skew', () => {
  const outOfRange = (dateHeader?: string) =>
    failure(
      401,
      { error: { code: 'TIMESTAMP_OUT_OF_RANGE', message: 'skewed' } },
      dateHeader ? { Date: dateHeader } : {},
    );
  const local = 1795049078000;
  const serverAhead = new Date(local + 400_000).toUTCString();

  it('learns the offset from the Date header, resends once with the corrected timestamp and keeps the key', async () => {
    const spy = vi.fn().mockResolvedValueOnce(outOfRange(serverAhead)).mockResolvedValueOnce(created());
    vi.stubGlobal('fetch', spy);

    // retryAttempts: 1: the resend is not counted
    const v = await new ProofAgeClient({ ...baseConfig, retryAttempts: 1, clock: () => local }).verifications().create({});

    expect(v?.id).toBe('ver_1');
    expect(spy).toHaveBeenCalledTimes(2);
    expect(headersOf(spy, 0)['X-Timestamp']).toBe('1795049078');
    expect(headersOf(spy, 1)['X-Timestamp']).toBe('1795049478');
    expect(headersOf(spy, 1)['Idempotency-Key']).toBe(headersOf(spy, 0)['Idempotency-Key']);
    expect(headersOf(spy, 1)['X-HMAC-Signature']).not.toBe(headersOf(spy, 0)['X-HMAC-Signature']);
  });

  it('applies the offset to every later call of the same client, GET included', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(outOfRange(serverAhead))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'ws' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'ws' }), { status: 200 }));
    vi.stubGlobal('fetch', spy);
    const client = new ProofAgeClient({ ...baseConfig, clock: () => local });

    await client.workspace().get();
    await client.workspace().get();

    expect(headersOf(spy, 1)['X-Timestamp']).toBe('1795049478');
    expect(headersOf(spy, 2)['X-Timestamp']).toBe('1795049478');
  });

  it('throws without a Date header', async () => {
    const spy = vi.fn(async () => outOfRange());
    vi.stubGlobal('fetch', spy);

    const e = (await new ProofAgeClient({ ...baseConfig, clock: () => local })
      .workspace()
      .get()
      .catch((x: unknown) => x)) as ProofAgeError;

    expect(e.code).toBe('TIMESTAMP_OUT_OF_RANGE');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('throws a second TIMESTAMP_OUT_OF_RANGE after one resend', async () => {
    const spy = vi.fn(async () => outOfRange(serverAhead));
    vi.stubGlobal('fetch', spy);

    const e = (await new ProofAgeClient({ ...baseConfig, clock: () => local })
      .verifications()
      .create({})
      .catch((x: unknown) => x)) as ProofAgeError;

    expect(e.code).toBe('TIMESTAMP_OUT_OF_RANGE');
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('re-attempts in a new second', () => {
  it('signs the retry of a keyed create in a later second even with a short retryDelay', async () => {
    const spy = vi.fn().mockResolvedValueOnce(failure(500)).mockResolvedValueOnce(created());
    vi.stubGlobal('fetch', spy);

    await new ProofAgeClient({ ...baseConfig, retryDelay: 100, clock: () => Date.now() }).verifications().create({});

    expect(Number(headersOf(spy, 1)['X-Timestamp'])).toBeGreaterThan(Number(headersOf(spy, 0)['X-Timestamp']));
    expect(headersOf(spy, 1)['X-HMAC-Signature']).not.toBe(headersOf(spy, 0)['X-HMAC-Signature']);
  });

  it('does not wait for a GET', async () => {
    const spy = vi.fn().mockResolvedValueOnce(failure(500)).mockResolvedValueOnce(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', spy);

    const started = Date.now();
    await new ProofAgeClient({ ...baseConfig, retryDelay: 1, clock: () => 1795049078000 }).workspace().get();

    expect(Date.now() - started).toBeLessThan(500);
    expect(headersOf(spy, 1)['X-Timestamp']).toBe(headersOf(spy, 0)['X-Timestamp']);
  });

  it('checks the second again when a timer wakes early', async () => {
    let now = 1795049078500;
    const realSetTimeout = globalThis.setTimeout;
    const waits: number[] = [];
    // Wake up after half the requested time: the second has not changed, so the client must wait again.
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms !== undefined && ms <= 2000) {
        waits.push(ms);
        now += Math.floor(ms / 2);
        fn();
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return realSetTimeout(fn, ms);
    }) as typeof setTimeout);
    const spy = vi.fn().mockResolvedValueOnce(failure(500)).mockResolvedValueOnce(created());
    vi.stubGlobal('fetch', spy);

    await new ProofAgeClient({ ...baseConfig, retryDelay: 1, clock: () => now }).verifications().create({});

    expect(waits.filter((ms) => ms > 1).length).toBeGreaterThan(1);
    expect(Number(headersOf(spy, 1)['X-Timestamp'])).toBeGreaterThan(Number(headersOf(spy, 0)['X-Timestamp']));
  });
});

describe('downloads, timeouts and frozen clocks', () => {
  const local = 1795049078000;
  const skewed = () =>
    failure(
      401,
      { error: { code: 'TIMESTAMP_OUT_OF_RANGE', message: 'skewed' } },
      { Date: new Date(local + 400_000).toUTCString() },
    );

  it('corrects clock skew on a download, resends once and reuses the offset', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(skewed())
      .mockResolvedValueOnce(new Response('bytes', { status: 200 }))
      .mockResolvedValueOnce(new Response('bytes', { status: 200 }));
    vi.stubGlobal('fetch', spy);
    const client = new ProofAgeClient({ ...baseConfig, clock: () => local });

    await client.verifications('v').downloadMedia('m');
    await client.verifications('v').downloadMedia('m');

    expect(spy).toHaveBeenCalledTimes(3);
    expect(headersOf(spy, 0)['X-Timestamp']).toBe('1795049078');
    expect(headersOf(spy, 1)['X-Timestamp']).toBe('1795049478');
    expect(headersOf(spy, 2)['X-Timestamp']).toBe('1795049478');
  });

  it('throws a second TIMESTAMP_OUT_OF_RANGE on a download', async () => {
    const spy = vi.fn(async () => skewed());
    vi.stubGlobal('fetch', spy);

    const e = (await new ProofAgeClient({ ...baseConfig, clock: () => local })
      .verifications('v')
      .downloadMedia('m')
      .catch((x: unknown) => x)) as ProofAgeError;

    expect(e.code).toBe('TIMESTAMP_OUT_OF_RANGE');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('does not count the wait for a new second against the timeout', async () => {
    const signals: boolean[] = [];
    const spy = vi.fn(async (_url: string, init: RequestInit) => {
      signals.push(init.signal!.aborted);
      return signals.length === 1 ? failure(500) : created();
    });
    vi.stubGlobal('fetch', spy);

    const v = await new ProofAgeClient({ ...baseConfig, timeout: 200, retryDelay: 1, clock: () => Date.now() })
      .verifications()
      .create({});

    expect(v?.id).toBe('ver_1');
    expect(signals).toEqual([false, false]);
  });

  it('waits once, not ten rounds, when the clock is frozen', async () => {
    const spy = vi.fn().mockResolvedValueOnce(failure(500)).mockResolvedValueOnce(created());
    vi.stubGlobal('fetch', spy);

    const started = Date.now();
    await new ProofAgeClient({ ...baseConfig, retryDelay: 1, clock: () => local }).verifications().create({});

    expect(Date.now() - started).toBeLessThan(3000);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('the Retry-After cap and the wait it reports', () => {
  const NOW = 1795049078000;
  const cfg = { apiKey: 'pk', secretKey: 'sk', baseUrl: 'https://api.test.com', retryDelay: 1, clock: () => NOW };
  const rateLimit = (headers: Record<string, string> = {}, body: unknown = { error: { code: 'RATE_LIMIT', message: 'slow' } }) =>
    failure(429, body, headers);

  it('reports an HTTP-date Retry-After as whole seconds from the client clock', async () => {
    const date = new Date(NOW + 90_000).toUTCString();
    const spy = vi.fn().mockResolvedValue(rateLimit({ 'Retry-After': date }));
    vi.stubGlobal('fetch', spy);
    const error = (await new ProofAgeClient({ ...cfg, retryAttempts: 3 }).workspace().get().catch((e: unknown) => e)) as RateLimitError;
    expect(error).toBeInstanceOf(RateLimitError);
    expect(error.retryAfter).toBe(90);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('treats a Retry-After that does not parse as absent', async () => {
    for (const header of ['soon', '', '   ']) {
      const spy = vi.fn(async () => rateLimit({ 'Retry-After': header }));
      vi.stubGlobal('fetch', spy);
      const error = (await new ProofAgeClient({ ...cfg, retryAttempts: 2 }).workspace().get().catch((e: unknown) => e)) as RateLimitError;
      expect(error).toBeInstanceOf(RateLimitError);
      expect(error.retryAfter, header).toBeNull();
      expect(spy, header).toHaveBeenCalledTimes(2);
    }
  });

  it.each(['-5', '0x10', '1.5', '1e3', '2 seconds', '+3'])('treats a Retry-After of %j as absent', async (header) => {
    const spy = vi.fn(async () => rateLimit({ 'Retry-After': header }));
    vi.stubGlobal('fetch', spy);
    const error = (await new ProofAgeClient({ ...cfg, retryAttempts: 2 }).workspace().get().catch((e: unknown) => e)) as RateLimitError;
    expect(error.retryAfter).toBeNull();
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('reads whole seconds and an HTTP-date, and nothing else', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => rateLimit({ 'Retry-After': '17' })));
    const error = (await new ProofAgeClient({ ...cfg, retryAttempts: 1 }).workspace().get().catch((e: unknown) => e)) as RateLimitError;
    expect(error.retryAfter).toBe(17);
  });

  it.each([Number.NaN, -5])('falls back to 60 s for a cap of %s', async (cap) => {
    const spy = vi.fn().mockResolvedValueOnce(rateLimit({ 'Retry-After': '61' }));
    vi.stubGlobal('fetch', spy);
    const error = await new ProofAgeClient({ ...cfg, retryAfterCap: cap }).workspace().get().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitError);
    expect(spy).toHaveBeenCalledTimes(1);

    const waited = vi
      .fn()
      .mockResolvedValueOnce(rateLimit({ 'Retry-After': '60' }))
      .mockResolvedValueOnce(new Response('{"id":"ws"}', { status: 200 }));
    vi.stubGlobal('fetch', waited);
    const delay = vi.spyOn(ProofAgeClient.prototype as unknown as { delay: (ms: number) => Promise<void> }, 'delay').mockResolvedValue();
    await new ProofAgeClient({ ...cfg, retryAfterCap: cap }).workspace().get();
    expect(delay).toHaveBeenCalledWith(60_000);
    expect(waited).toHaveBeenCalledTimes(2);
  });

  it('Infinity as the cap always waits', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(rateLimit({ 'Retry-After': '86400' }))
      .mockResolvedValueOnce(new Response('{"id":"ws"}', { status: 200 }));
    vi.stubGlobal('fetch', spy);
    const delay = vi.spyOn(ProofAgeClient.prototype as unknown as { delay: (ms: number) => Promise<void> }, 'delay').mockResolvedValue();
    await new ProofAgeClient({ ...cfg, retryAfterCap: Number.POSITIVE_INFINITY }).workspace().get();
    expect(delay).toHaveBeenCalledWith(86_400_000);
  });

  it('a 429 on a media download carries retryAfter and is not retried', async () => {
    const spy = vi.fn().mockResolvedValue(rateLimit({ 'Retry-After': '7' }));
    vi.stubGlobal('fetch', spy);
    const error = (await new ProofAgeClient({ ...cfg, retryAttempts: 3 })
      .verifications('v')
      .downloadMedia('m')
      .catch((e: unknown) => e)) as RateLimitError;
    expect(error).toBeInstanceOf(RateLimitError);
    expect(error.retryAfter).toBe(7);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('reads the cap from PROOFAGE_RETRY_AFTER_CAP', async () => {
    vi.stubEnv('PROOFAGE_RETRY_AFTER_CAP', '5');
    const spy = vi.fn().mockResolvedValueOnce(rateLimit({ 'Retry-After': '10' }));
    vi.stubGlobal('fetch', spy);
    const error = await new ProofAgeClient(cfg).workspace().get().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitError);
    expect(spy).toHaveBeenCalledTimes(1);
    vi.unstubAllEnvs();
  });

  it('the option wins over PROOFAGE_RETRY_AFTER_CAP', async () => {
    vi.stubEnv('PROOFAGE_RETRY_AFTER_CAP', '5');
    expect(new ProofAgeClient({ ...cfg, retryAfterCap: 120 }).getConfig().retryAfterCap).toBe(120);
    vi.unstubAllEnvs();
  });

  it('retries a 429 that names any other code, when it sends no Retry-After', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(rateLimit({}, { error: { code: 'SOMETHING_NEW', message: 'slow' } }))
      .mockResolvedValueOnce(new Response('{"id":"ws"}', { status: 200 }));
    vi.stubGlobal('fetch', spy);
    await new ProofAgeClient(cfg).workspace().get();
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('raises REAUTH_RATE_LIMITED at once with no wait, even when a Retry-After is sent', async () => {
    const spy = vi
      .fn()
      .mockResolvedValue(rateLimit({ 'Retry-After': '5' }, { error: { code: 'REAUTH_RATE_LIMITED', message: 'x' } }));
    vi.stubGlobal('fetch', spy);
    const error = (await new ProofAgeClient(cfg).workspace().get().catch((e: unknown) => e)) as RateLimitError;
    expect(error.retryAfter).toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
