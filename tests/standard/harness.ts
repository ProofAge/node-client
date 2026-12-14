import { expect, vi } from 'vitest';
import { ProofAgeClient, ProofAgeError } from '../../src/index.js';

export const FIXTURE_CLOCK_MS = 1795049078000;
export const FIXTURE_API_KEY = 'vector-api-key-2026';
export const BASE_URL = 'https://api.example.com';

export interface FixtureResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export type Step =
  | { response: FixtureResponse }
  | { success: true }
  | { transport: 'not_sent' | 'sent' };

export interface SentRequest {
  method: string;
  url: string;
  /** The raw path after BASE_URL, query cut off. */
  path: string;
  /** The query, percent-decoded (`+` stays a plus: this is not form decoding). */
  query: Record<string, string>;
  /** Lower-case header names. */
  headers: Record<string, string>;
}

function decodeQuery(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw === '') {
    return out;
  }
  for (const pair of raw.split('&')) {
    const eq = pair.indexOf('=');
    const key = eq === -1 ? pair : pair.slice(0, eq);
    const value = eq === -1 ? '' : pair.slice(eq + 1);
    out[decodeURIComponent(key)] = decodeURIComponent(value);
  }
  return out;
}

function transportFailure(kind: 'not_sent' | 'sent'): TypeError {
  const code = kind === 'not_sent' ? 'ECONNREFUSED' : 'ECONNRESET';
  return Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
}

function respond(r: FixtureResponse): Response {
  return new Response(r.body === '' ? null : r.body, { status: r.status, headers: r.headers });
}

/**
 * Stubs global fetch with the steps, in order. A call past the last step fails the test.
 * `rejections` holds the error each transport step rejected with, in order.
 */
export function fakeTransport(
  steps: Step[],
  success: FixtureResponse = { status: 200, headers: {}, body: '{}' },
): { requests: SentRequest[]; rejections: unknown[] } {
  const requests: SentRequest[] = [];
  const rejections: unknown[] = [];
  let next = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      const rest = url.startsWith(BASE_URL) ? url.slice(BASE_URL.length) : url;
      const q = rest.indexOf('?');
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries((init.headers ?? {}) as Record<string, string>)) {
        headers[k.toLowerCase()] = v;
      }
      requests.push({
        method: String(init.method ?? 'GET'),
        url,
        path: q === -1 ? rest : rest.slice(0, q),
        query: decodeQuery(q === -1 ? '' : rest.slice(q + 1)),
        headers,
      });
      const step = steps[next++];
      if (step === undefined) {
        throw new Error(`The fake transport has no step for request ${next}`);
      }
      if ('transport' in step) {
        const error = transportFailure(step.transport);
        rejections.push(error);
        throw error;
      }
      return respond('success' in step ? success : step.response);
    }),
  );
  return { requests, rejections };
}

/**
 * Replaces the client's sleep with one that records the wait and advances a fake clock by it.
 * `sleeps` holds each wait in milliseconds with the number of requests made when it began, so
 * the sleeps between two requests can be summed.
 */
export function recordSleeps(requestCount: () => number): {
  sleeps: Array<{ ms: number; afterRequests: number }>;
  clock: () => number;
} {
  let now = FIXTURE_CLOCK_MS;
  const sleeps: Array<{ ms: number; afterRequests: number }> = [];
  vi.spyOn(ProofAgeClient.prototype as unknown as { delay: (ms: number) => Promise<void> }, 'delay').mockImplementation(
    async (ms: number) => {
      sleeps.push({ ms, afterRequests: requestCount() });
      now += ms;
    },
  );
  return { sleeps, clock: () => now };
}

export function clientFor(options: {
  secret: string;
  maxAttempts?: number;
  retryAfterCap?: number;
  clock?: () => number;
}): ProofAgeClient {
  return new ProofAgeClient({
    apiKey: FIXTURE_API_KEY,
    secretKey: options.secret,
    baseUrl: BASE_URL,
    retryAttempts: options.maxAttempts ?? 3,
    clock: options.clock ?? (() => FIXTURE_CLOCK_MS),
    ...(options.retryAfterCap === undefined ? {} : { retryAfterCap: options.retryAfterCap }),
  } as ConstructorParameters<typeof ProofAgeClient>[0]);
}

/** Makes the public call a fixture names. */
export async function call(
  client: ProofAgeClient,
  operation: string,
  args: Record<string, string>,
  extra: { idempotencyKey?: string } = {},
): Promise<unknown> {
  switch (operation) {
    case 'getVerification':
      return client.verifications(args.verification).get();
    case 'createVerification':
      return client.verifications().create({}, extra);
    case 'submitVerification':
      return client.verifications(args.verification).submit();
    case 'deleteWebhookSubscription':
      return client.webhookSubscriptions().delete(args.subscription!);
    case 'erasePersonalData':
      return client.verifications(args.verification).erasePersonalData({ reason_code: 'test_data' });
    case 'downloadVerificationMedia':
      return client.verifications(args.verification).downloadMedia(args.media!);
    default:
      throw new Error(`Unknown fixture operation "${operation}"`);
  }
}

const KINDS: Array<[string, string]> = [
  ['BadRequestError', 'bad_request'],
  ['AuthenticationError', 'authentication'],
  ['PaymentRequiredError', 'payment_required'],
  ['PermissionError', 'permission'],
  ['NotFoundError', 'not_found'],
  ['ConflictError', 'conflict'],
  ['ValidationError', 'validation'],
  ['RateLimitError', 'rate_limit'],
  ['ServerError', 'server'],
  ['NetworkError', 'network'],
  ['WebhookVerificationError', 'webhook_verification'],
];

/** The standard's `error_kind` of an error, by its exact class; `base` only for ProofAgeError itself. */
export function kindOf(error: unknown): string {
  expect(error).toBeInstanceOf(ProofAgeError);
  const name = (error as object).constructor.name;
  if ((error as object).constructor === ProofAgeError) {
    return 'base';
  }
  const found = KINDS.find(([cls]) => cls === name);
  if (found === undefined) {
    throw new Error(`${name} is not an error kind of the standard`);
  }
  return found[1];
}

/** Awaits a call that must fail, and returns what it threw. */
export async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('The call was expected to fail and succeeded');
}
