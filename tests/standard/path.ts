import { createHmac } from 'node:crypto';
import { expect } from 'vitest';
import { call, clientFor, failure, fakeTransport } from './harness.js';

interface PathFile {
  secret: string;
  operations: Record<string, { method: string; template: string }>;
}

interface PathCase {
  operation: string;
  args: Record<string, string>;
  expect: { path?: string; may_reject?: boolean; rejected?: true };
}

export async function runPathSegment(c: PathCase, file: PathFile): Promise<void> {
  const { requests } = fakeTransport([{ success: true }], { status: 200, headers: {}, body: '{}' });
  const client = clientFor({ secret: file.secret, maxAttempts: 1 });
  const operation = file.operations[c.operation]!;

  if (c.expect.rejected === true) {
    const error = await failure(call(client, c.operation, c.args));
    expect(error).toBeInstanceOf(TypeError);
    expect(requests, 'a refused id sends nothing').toHaveLength(0);
    return;
  }

  // This SDK encodes an id instead of refusing it, so every case that has a path is sent.
  await call(client, c.operation, c.args);
  expect(requests).toHaveLength(1);
  const request = requests[0]!;
  expect(request.path).toBe(c.expect.path);
  expect(request.method).toBe(operation.method);
  const signed = createHmac('sha256', file.secret)
    .update(`${request.headers['x-timestamp']}.${operation.method}${request.path}`)
    .digest('hex');
  expect(request.headers['x-hmac-signature'], 'the signed path is the sent path').toBe(signed);
}
