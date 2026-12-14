import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AuthenticationError,
  BadRequestError,
  ConflictError,
  NetworkError,
  NotFoundError,
  PaymentRequiredError,
  PermissionError,
  ProofAgeClient,
  ProofAgeError,
  RateLimitError,
  ServerError,
  ValidationError,
  WebhookVerificationError,
} from '../src/index.js';

const config = { apiKey: 'pk', secretKey: 'sk', baseUrl: 'https://api.test.com', retryDelay: 1, clock: () => 1795049078000 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('error classes', () => {
  it('every error class descends from ProofAgeError and is named after itself', () => {
    const errors = [
      new BadRequestError('x', 400),
      new AuthenticationError('x', 401),
      new PaymentRequiredError('x', 402),
      new PermissionError('x', 403),
      new NotFoundError('x', 404),
      new ConflictError('x', 409),
      new ValidationError('x', 422, {}),
      new RateLimitError('x', 429, null),
      new ServerError('x', 500),
      new NetworkError('x', { cause: new Error('y') }),
      new WebhookVerificationError('INVALID_SIGNATURE', 'x'),
    ];
    for (const e of errors) {
      expect(e).toBeInstanceOf(ProofAgeError);
      expect(e).toBeInstanceOf(Error);
      expect(e.name).toBe(e.constructor.name);
    }
  });

  it('a webhook verification error is a ProofAgeError that keeps code and httpStatus', () => {
    const e = new WebhookVerificationError('CONFIGURATION_ERROR', 'x', 418);
    expect(e).toBeInstanceOf(ProofAgeError);
    expect([e.code, e.httpStatus, e.statusCode, e.name]).toEqual(['CONFIGURATION_ERROR', 418, 418, 'WebhookVerificationError']);
    expect(e.getErrorCode()).toBe('CONFIGURATION_ERROR');
  });

  it('a network error has status 0 and the original as its cause', () => {
    const cause = new TypeError('fetch failed');
    const e = new NetworkError('Network error: fetch failed', { cause });
    expect([e.statusCode, e.cause]).toEqual([0, cause]);
  });
});

describe('failures below HTTP', () => {
  it('the SDK timeout is a NetworkError that says so and keeps the abort as its cause', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal!.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')));
          }),
      ),
    );
    const client = new ProofAgeClient({ ...config, timeout: 20, retryAttempts: 1 });
    const error = (await client.workspace().get().catch((e: unknown) => e)) as NetworkError;
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.message).toBe('Request timed out after 20 ms');
    expect((error.cause as DOMException).name).toBe('AbortError');
  });

  it('a body that breaks off after the headers is a NetworkError, and a POST is not retried after it', async () => {
    const broken = new TypeError('terminated');
    const fetchSpy = vi.fn(async () => {
      const res = new Response('{}', { status: 200 });
      vi.spyOn(res, 'text').mockRejectedValue(broken);
      return res;
    });
    vi.stubGlobal('fetch', fetchSpy);
    const error = (await new ProofAgeClient({ ...config, retryAttempts: 3 })
      .verifications('v')
      .submit()
      .catch((e: unknown) => e)) as NetworkError;
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.cause).toBe(broken);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('a failed media download is a NetworkError with its cause', async () => {
    const original = new TypeError('fetch failed');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(original));
    const error = (await new ProofAgeClient(config).verifications('v').downloadMedia('m').catch((e: unknown) => e)) as NetworkError;
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.cause).toBe(original);
  });

  it('a GET that fails on every attempt throws the last failure wrapped, after 3 requests', async () => {
    const failures = [new TypeError('fetch failed'), new TypeError('fetch failed'), new TypeError('fetch failed')];
    const fetchSpy = vi.fn();
    failures.forEach((f) => fetchSpy.mockRejectedValueOnce(f));
    vi.stubGlobal('fetch', fetchSpy);
    const error = (await new ProofAgeClient({ ...config, retryAttempts: 3 }).workspace().get().catch((e: unknown) => e)) as NetworkError;
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.cause).toBe(failures[2]);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  const shapes: Array<[string, () => unknown]> = [
    ['Deno', () => new TypeError('error sending request for url (https://api.test.com/v1/workspace): client error (Connect): tcp connect error')],
    ['Bun', () => Object.assign(new Error('Unable to connect'), { code: 'ConnectionRefused' })],
    ['Workers', () => new Error('internal error; reference = abc123')],
    ['zlib', () => Object.assign(new Error('unexpected end of file'), { code: 'Z_BUF_ERROR' })],
    ['undici headers timeout', () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('Headers Timeout Error'), { name: 'HeadersTimeoutError', code: 'UND_ERR_HEADERS_TIMEOUT' }) })],
    ['cross-realm TypeError', () => ({ name: 'TypeError', message: 'whatever the other realm says' })],
    ['a string', () => 'boom'],
  ];

  it.each(shapes)('a %s failure is a NetworkError with its cause, retried on a GET', async (_name, make) => {
    const original = make();
    const fetchSpy = vi.fn().mockRejectedValue(original);
    vi.stubGlobal('fetch', fetchSpy);
    const error = (await new ProofAgeClient({ ...config, retryAttempts: 3 }).workspace().get().catch((e: unknown) => e)) as NetworkError;
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.cause).toBe(original);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    const download = (await new ProofAgeClient(config).verifications('v').downloadMedia('m').catch((e: unknown) => e)) as NetworkError;
    expect(download).toBeInstanceOf(NetworkError);
  });

  it('a Bun or Deno connection failure counts as never sent, so a POST is retried', async () => {
    const fetchSpy = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('Unable to connect'), { code: 'FailedToOpenSocket' }))
      .mockRejectedValueOnce(new TypeError('error sending request for url (x): client error (Connect): dns error'))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    await new ProofAgeClient({ ...config, retryAttempts: 3 }).verifications('v').submit();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it.each([new RangeError('bad'), new SyntaxError('bad'), new ReferenceError('bad'), new EvalError('bad')])(
    'a %s is a bug in code: it propagates unwrapped and is not retried',
    async (bug) => {
      const fetchSpy = vi.fn().mockRejectedValue(bug);
      vi.stubGlobal('fetch', fetchSpy);
      const get = await new ProofAgeClient({ ...config, retryAttempts: 3 }).workspace().get().catch((e: unknown) => e);
      expect(get).toBe(bug);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const download = await new ProofAgeClient(config).verifications('v').downloadMedia('m').catch((e: unknown) => e);
      expect(download).toBe(bug);
    },
  );

  it('a user agent with a newline is refused when the client is built', () => {
    expect(() => new ProofAgeClient({ ...config, userAgent: 'bad\nagent' })).toThrow(ProofAgeError);
  });

  it.each([
    ['an API key with a newline', { apiKey: 'pk\nx' }],
  ])('%s throws raw, once, before any fetch', async (_name, override) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const client = new ProofAgeClient({ ...config, retryAttempts: 3, ...override } as never);
    for (const run of [() => client.workspace().get(), () => client.verifications('v').downloadMedia('m')]) {
      const error = await run().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TypeError);
      expect(error).not.toBeInstanceOf(ProofAgeError);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a download stream supports a BYOB reader where the runtime does', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })));
    const stream = await new ProofAgeClient(config).verifications('v').downloadMedia('m');
    let reader: ReadableStreamBYOBReader;
    try {
      reader = stream.getReader({ mode: 'byob' });
    } catch {
      return; // the runtime has no byte streams
    }
    const { value } = await reader.read(new Uint8Array(8));
    expect([...value!]).toEqual([1, 2, 3]);
    expect((await reader.read(new Uint8Array(8))).done).toBe(true);
  });

  it('a download body with an empty chunk in the middle still arrives whole, by default and BYOB reader', async () => {
    const chunks = () => [new Uint8Array([1, 2, 3]), new Uint8Array(0), new Uint8Array([4, 5])];
    const body = () =>
      new ReadableStream<Uint8Array>({
        start(c) {
          chunks().forEach((chunk) => c.enqueue(chunk));
          c.close();
        },
      });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body(), { status: 200 })));
    const client = new ProofAgeClient(config);

    const bytes: number[] = [];
    const reader = (await client.verifications('v').downloadMedia('m')).getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      bytes.push(...r.value);
    }
    expect(bytes).toEqual([1, 2, 3, 4, 5]);

    const stream = await client.verifications('v').downloadMedia('m');
    let byob: ReadableStreamBYOBReader;
    try {
      byob = stream.getReader({ mode: 'byob' });
    } catch {
      return; // the runtime has no byte streams
    }
    const got: number[] = [];
    for (let r = await byob.read(new Uint8Array(16)); !r.done; r = await byob.read(new Uint8Array(16))) {
      got.push(...r.value);
    }
    expect(got).toEqual([1, 2, 3, 4, 5]);
  });

  it('a read error in a download stream is a NetworkError with its cause', async () => {
    const reset = new TypeError('terminated');
    const body = () =>
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new Uint8Array([1, 2]));
        },
        pull() {
          throw reset;
        },
      });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body(), { status: 200 })));
    const stream = await new ProofAgeClient(config).verifications('v').downloadMedia('m');
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2]));
    const error = (await reader.read().catch((e: unknown) => e)) as NetworkError;
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.cause).toBe(reset);
  });

  it('downloadMediaTo turns a mid-file reset into a NetworkError', async () => {
    const reset = new TypeError('terminated');
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array([1]));
      },
      pull() {
        throw reset;
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })));
    const path = join(mkdtempSync(join(tmpdir(), 'proofage-dl-')), 'out.bin');
    const error = (await new ProofAgeClient(config).verifications('v').downloadMediaTo('m', path).catch((e: unknown) => e)) as NetworkError;
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.cause).toBe(reset);
  });

  it('a webhook verification error keeps code as an own enumerable property', () => {
    const e = new WebhookVerificationError('INVALID_SIGNATURE', 'bad', 401);
    expect(JSON.parse(JSON.stringify(e)).code).toBe('INVALID_SIGNATURE');
    expect(JSON.parse(JSON.stringify(e)).httpStatus).toBe(401);
    expect(({ ...e } as Record<string, unknown>).code).toBe('INVALID_SIGNATURE');
    expect(Object.keys(e)).not.toContain('reasonCode');
    expect(e.code).toBe('INVALID_SIGNATURE');
  });

  it('a bad argument is still a TypeError, not a NetworkError', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const error = await new ProofAgeClient(config).verifications().create({}, { idempotencyKey: 'has space' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(ProofAgeError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
