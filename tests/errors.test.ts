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
    const failures = [new TypeError('first'), new TypeError('second'), new TypeError('third')];
    const fetchSpy = vi.fn();
    failures.forEach((f) => fetchSpy.mockRejectedValueOnce(f));
    vi.stubGlobal('fetch', fetchSpy);
    const error = (await new ProofAgeClient({ ...config, retryAttempts: 3 }).workspace().get().catch((e: unknown) => e)) as NetworkError;
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.cause).toBe(failures[2]);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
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
