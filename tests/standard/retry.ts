import { expect } from 'vitest';
import { ProofAgeError } from '../../src/index.js';
import { call, clientFor, fakeTransport, kindOf, recordSleeps } from './harness.js';
import type { FixtureResponse, SentRequest, Step } from './harness.js';

interface Operation {
  method: string;
  path: string;
  keyed: boolean;
  args: Record<string, string>;
  success: FixtureResponse;
}

interface RetryFile {
  secret?: string;
  defaults: { max_attempts: number; retry_after_cap: number };
  operations: Record<string, Operation>;
}

interface RetryCase {
  operation: string;
  config?: { max_attempts?: number; retry_after_cap?: number };
  idempotency_key?: string;
  steps: Step[];
  expect: {
    attempts: number;
    waits: Array<number | 'backoff'>;
    outcome: { result: 'success' } | { result: 'error'; error_kind: string; status: number | null; code: string | null; retry_after?: number | null };
  };
}

const SECRET = 'vector-secret-2026';

/**
 * Which gaps between two requests follow an answer that starts an uncounted resend: a 401
 * REPLAYED_REQUEST on a request other than GET (the first time), and a 401 TIMESTAMP_OUT_OF_RANGE
 * that carries a parseable Date (the first time). Those gaps are not compared.
 */
function resendGaps(steps: Step[], method: string): Set<number> {
  const gaps = new Set<number>();
  let replayed = false;
  let skewed = false;
  steps.forEach((step, i) => {
    if (!('response' in step) || step.response.status !== 401) {
      return;
    }
    const code = (JSON.parse(step.response.body || '{}') as { error?: { code?: string } }).error?.code;
    const date = Object.entries(step.response.headers).find(([k]) => k.toLowerCase() === 'date')?.[1];
    if (code === 'REPLAYED_REQUEST' && method !== 'GET' && !replayed) {
      replayed = true;
      gaps.add(i + 1);
    } else if (code === 'TIMESTAMP_OUT_OF_RANGE' && date !== undefined && Number.isFinite(Date.parse(date)) && !skewed) {
      skewed = true;
      gaps.add(i + 1);
    }
  });
  return gaps;
}

export async function runRetrySequence(c: RetryCase, file: RetryFile): Promise<void> {
  const operation = file.operations[c.operation]!;
  const { requests } = fakeTransport(c.steps, operation.success);
  const { sleeps, clock } = recordSleeps(() => requests.length);
  const client = clientFor({
    secret: SECRET,
    maxAttempts: c.config?.max_attempts ?? file.defaults.max_attempts,
    retryAfterCap: c.config?.retry_after_cap ?? file.defaults.retry_after_cap,
    clock,
  });

  const outcome = await Promise.resolve(
    call(client, c.operation, operation.args, c.idempotency_key === undefined ? {} : { idempotencyKey: c.idempotency_key }),
  ).then(
    () => ({ threw: false as const }),
    (error: unknown) => ({ threw: true as const, error }),
  );

  expect(requests).toHaveLength(c.expect.attempts);

  // The recorded wait of a gap is the sum of every sleep between the two requests.
  const skipped = resendGaps(c.steps, operation.method);
  const waits: Array<number | undefined> = [];
  for (let gap = 1; gap < requests.length; gap++) {
    const total = sleeps.filter((s) => s.afterRequests === gap).reduce((sum, s) => sum + s.ms, 0);
    waits.push(skipped.has(gap) ? undefined : total);
  }
  const compared = waits.filter((w): w is number => w !== undefined);
  expect(compared, 'number of waits').toHaveLength(c.expect.waits.length);
  c.expect.waits.forEach((expected, i) => {
    const recorded = compared[i]! / 1000;
    if (expected === 'backoff') {
      expect(recorded, `wait ${i}`).toBeGreaterThan(0);
    } else if (operation.method === 'GET') {
      expect(recorded, `wait ${i}`).toBe(expected);
    } else {
      expect(recorded, `wait ${i}`).toBeGreaterThanOrEqual(expected);
      expect(recorded, `wait ${i}`).toBeLessThanOrEqual(expected + 1.1);
    }
  });

  const want = c.expect.outcome;
  if (want.result === 'success') {
    expect(outcome.threw, 'the call must succeed').toBe(false);
  } else {
    expect(outcome.threw, 'the call must fail').toBe(true);
    const error = (outcome as { error: unknown }).error as ProofAgeError & { retryAfter?: number | null };
    expect(kindOf(error)).toBe(want.error_kind);
    expect(error.statusCode).toBe(want.status ?? 0);
    expect(error.code ?? null).toBe(want.code);
    if (Object.hasOwn(want, 'retry_after')) {
      expect(error.retryAfter).toBe(want.retry_after);
    }
  }

  assertSigned(requests, operation.keyed, c.idempotency_key);
}

function assertSigned(requests: SentRequest[], keyed: boolean, key: string | undefined): void {
  let previous = 0;
  for (const request of requests) {
    expect(request.headers['x-hmac-signature']).toMatch(/^[0-9a-f]{64}$/);
    const timestamp = Number(request.headers['x-timestamp']);
    expect(Number.isInteger(timestamp)).toBe(true);
    expect(timestamp, 'each attempt is signed again with a later timestamp').toBeGreaterThan(previous);
    previous = timestamp;
  }
  if (keyed) {
    const first = requests[0]!.headers['idempotency-key'];
    expect(first).toBeTruthy();
    for (const request of requests) {
      expect(request.headers['idempotency-key']).toBe(first);
    }
    if (key !== undefined) {
      expect(first).toBe(key);
    }
  } else {
    for (const request of requests) {
      expect(request.headers['idempotency-key']).toBeUndefined();
    }
  }
}

