import { expect, vi } from 'vitest';
import { ProofAgeError } from '../../src/index.js';
import { call, clientFor, failure, fakeTransport, kindOf } from './harness.js';
import type { FixtureResponse } from './harness.js';

interface ErrorsFile {
  secret?: string;
  operation: string;
  args: Record<string, string>;
}

const SECRET = 'vector-secret-2026';

export async function runErrorResponse(
  c: { response: FixtureResponse; expect: Record<string, unknown> },
  file: ErrorsFile,
): Promise<void> {
  vi.unstubAllGlobals();
  const { requests } = fakeTransport([{ response: c.response }]);
  const error = (await failure(call(clientFor({ secret: SECRET, maxAttempts: 1 }), file.operation, file.args))) as ProofAgeError & {
    retryAfter?: number | null;
    getErrors?: () => Record<string, string[]>;
  };
  expect(kindOf(error)).toBe(c.expect.error_kind);
  expect(error.statusCode).toBe(c.expect.status);
  expect(error.code ?? null).toBe(c.expect.code);
  if (Object.hasOwn(c.expect, 'retry_after')) {
    expect(error.retryAfter).toBe(c.expect.retry_after);
  }
  if (Object.hasOwn(c.expect, 'field_errors')) {
    expect(error.getErrors?.()).toEqual(c.expect.field_errors);
  }
  expect(requests).toHaveLength(1);
}

export async function runErrorTransport(c: { transport: 'not_sent' | 'sent'; expect: Record<string, unknown> }, file: ErrorsFile): Promise<void> {
  vi.unstubAllGlobals();
  const { requests, rejections } = fakeTransport([{ transport: c.transport }]);
  const error = (await failure(call(clientFor({ secret: SECRET, maxAttempts: 1 }), file.operation, file.args))) as ProofAgeError;
  expect(kindOf(error)).toBe(c.expect.error_kind);
  expect(error.statusCode).toBe(0);
  expect(error.cause).toBe(rejections[0]);
  expect(requests).toHaveLength(1);
}
