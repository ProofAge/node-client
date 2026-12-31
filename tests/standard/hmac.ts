import { expect } from 'vitest';
import { generateHmacSignature, generateHmacSignatureForFiles, verifyWebhookSignature, withQuery } from '../../src/index.js';

interface Vector {
  name: string;
  method: string;
  path: string;
  query?: string;
  body?: string;
  fields?: Record<string, unknown>;
  files?: Array<{ content_base64: string }>;
  timestamp?: string | number;
  canonical: string;
  expected: string;
  payload?: string;
  expected_canonical?: string;
}

function splitPath(path: string): { version: string; endpoint: string } {
  const [, version, ...rest] = path.split('/');
  return { version: version!, endpoint: rest.join('/') };
}

function jsonRequest(v: Vector, secret: string, timestamp?: string): void {
  const { version, endpoint } = splitPath(v.path);
  // A vector's query is what some client might send. The SDK rebuilds it from its parameters
  // (URLSearchParams decodes `+` as a space, as PHP does), and the string it builds is the one
  // it both requests and signs, so it must match the canonical form.
  const signed = v.query === undefined ? endpoint : withQuery(endpoint, Object.fromEntries(new URLSearchParams(v.query)));
  const body = v.body ?? '';
  const prefix = timestamp === undefined ? '' : `${timestamp}.`;
  expect(`${prefix}${v.method.toUpperCase()}/${version}/${signed}${body}`).toBe(v.canonical);
  expect(generateHmacSignature(secret, v.method, version, signed, body, timestamp)).toBe(v.expected);
}

function multipartRequest(v: Vector, secret: string, timestamp?: string): void {
  const { version, endpoint } = splitPath(v.path);
  const files = (v.files ?? []).map((f) => Buffer.from(f.content_base64, 'base64'));
  expect(generateHmacSignatureForFiles(secret, v.method, version, endpoint, v.fields ?? {}, files, timestamp)).toBe(v.expected);
}

export function runHmacRequest(v: Vector, file: { secret: string }): void {
  jsonRequest(v, file.secret);
}

export function runHmacMultipart(v: Vector, file: { secret: string }): void {
  multipartRequest(v, file.secret);
}

export function runHmacTimestamped(v: Vector & { form: 'json' | 'multipart' }, file: { secret: string }): void {
  expect(v.canonical.startsWith(`${v.timestamp}.`)).toBe(true);
  if (v.form === 'json') {
    jsonRequest(v, file.secret, String(v.timestamp));
  } else {
    multipartRequest(v, file.secret, String(v.timestamp));
  }
}

export function runHmacWebhook(v: Vector, file: { secret: string }): void {
  const verify = (signature: string): void =>
    verifyWebhookSignature({
      rawBody: v.payload!,
      signature,
      timestamp: v.timestamp as number,
      authClient: 'pk',
      apiKey: 'pk',
      secretKey: file.secret,
      tolerance: Number.MAX_SAFE_INTEGER,
    });
  expect(() => verify(v.expected)).not.toThrow();
  if (v.expected_canonical !== undefined) {
    expect(() => verify(v.expected_canonical!)).toThrow(expect.objectContaining({ code: 'INVALID_SIGNATURE' }));
  }
}
