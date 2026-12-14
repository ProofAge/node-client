import { constantTimeEqual, hmacSha256Hex, randomUuid } from './crypto.js';
import { WebhookVerificationError, type WebhookVerificationErrorCode } from './errors.js';
import type { Reason } from './reasons.js';
import type { VerificationStatus, WebhookEvent, WebhookPayload } from './types.js';

function envStr(key: string): string | undefined {
  return typeof process !== 'undefined' ? process.env[key] : undefined;
}

function envInt(key: string): number | undefined {
  const v = envStr(key);
  if (v === undefined || v === '') return undefined;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : undefined;
}

export interface VerifyWebhookSignatureInput {
  /** Raw request body string (must match bytes ProofAge signed). */
  rawBody: string;
  signature: string | null | undefined;
  timestamp: string | number | null | undefined;
  authClient: string | null | undefined;
  /** Falls back to PROOFAGE_SECRET_KEY env var. */
  secretKey?: string | undefined;
  /** Falls back to PROOFAGE_API_KEY env var. */
  apiKey?: string | undefined;
  /** Seconds. Falls back to PROOFAGE_WEBHOOK_TOLERANCE env var, then 300. */
  tolerance?: number;
}

function throwErr(code: WebhookVerificationErrorCode, message: string, status = 401): never {
  throw new WebhookVerificationError(code, message, status);
}

function generateExpectedSignature(payload: string, timestamp: number, secretKey: string): string {
  return hmacSha256Hex(secretKey, `${timestamp}.${payload}`);
}

function signaturesMatch(signature: string, expected: string): boolean {
  return constantTimeEqual(signature, expected);
}

/** Default cap of `handleWebhook()` / `webhookHandler()`: a larger body is refused before any hashing. */
export const DEFAULT_WEBHOOK_MAX_BODY_BYTES = 1024 * 1024;

/**
 * A body larger than this (in UTF-8 bytes) is checked against its raw bytes only, never re-encoded:
 * the re-encoding fallback parses input that is not authenticated yet.
 */
const CANONICAL_FALLBACK_MAX_BYTES = 128 * 1024;

function fitsCanonicalFallback(payload: string): boolean {
  // A UTF-8 encoding is never shorter than the string's UTF-16 length, so a longer string is over
  // the limit without encoding it.
  if (payload.length > CANONICAL_FALLBACK_MAX_BYTES) {
    return false;
  }
  return new TextEncoder().encode(payload).byteLength <= CANONICAL_FALLBACK_MAX_BYTES;
}

function canonicalizeJsonPayload(payload: string): string | null {
  if (payload === '' || !fitsCanonicalFallback(payload)) {
    return null;
  }

  try {
    return JSON.stringify(JSON.parse(payload));
  } catch {
    return null;
  }
}

/**
 * Verify ProofAge webhook HMAC (same algorithm as Laravel `WebhookSignatureVerifier` + middleware checks).
 * Keys and tolerance resolve from process.env when not provided — same env names as Laravel package.
 */
export function verifyWebhookSignature(input: VerifyWebhookSignatureInput): void {
  const {
    rawBody,
    signature,
    timestamp,
    authClient,
  } = input;

  const secretKey = input.secretKey ?? envStr('PROOFAGE_SECRET_KEY');
  const apiKey = input.apiKey ?? envStr('PROOFAGE_API_KEY');
  const requestedTolerance = input.tolerance ?? envInt('PROOFAGE_WEBHOOK_TOLERANCE') ?? 300;
  // NaN (e.g. Number(undefined)) would turn the timestamp check off, since `x > NaN` is always
  // false; a negative value makes no sense. Both fall back to the default. Infinity stays a
  // deliberate "no limit".
  const tolerance = !Number.isNaN(requestedTolerance) && requestedTolerance >= 0 ? requestedTolerance : 300;

  if (!signature) {
    throwErr('MISSING_SIGNATURE', 'X-HMAC-Signature header is required');
  }
  if (typeof signature !== 'string') {
    // e.g. a header repeated into an array by the framework: refuse it as a bad signature.
    throwErr('INVALID_SIGNATURE', 'X-HMAC-Signature header is invalid');
  }
  if (timestamp === null || timestamp === undefined || timestamp === '') {
    throwErr('MISSING_TIMESTAMP', 'X-Timestamp header is required');
  }
  if (!authClient) {
    throwErr('MISSING_AUTH_CLIENT', 'X-Auth-Client header is required');
  }
  if (!secretKey || !apiKey) {
    throwErr('CONFIGURATION_ERROR', 'Webhook verification requires apiKey and secretKey (set PROOFAGE_API_KEY / PROOFAGE_SECRET_KEY)', 418);
  }

  if (authClient !== apiKey) {
    throwErr('INVALID_AUTH_CLIENT', 'X-Auth-Client header is invalid');
  }

  // Digits only: parseInt would read "1795049078abc" and "0x10" as numbers.
  const ts = typeof timestamp === 'string' ? (/^\d+$/.test(timestamp) ? Number(timestamp) : Number.NaN) : timestamp;
  if (!Number.isFinite(ts)) {
    throwErr('MISSING_TIMESTAMP', 'X-Timestamp header is invalid');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - ts) > tolerance) {
    throwErr('TIMESTAMP_TOO_OLD', 'Timestamp is outside allowed tolerance');
  }

  const expected = generateExpectedSignature(rawBody, ts, secretKey);

  if (signaturesMatch(signature, expected)) {
    return;
  }

  const canonicalBody = canonicalizeJsonPayload(rawBody);

  if (
    canonicalBody !== null
    && canonicalBody !== rawBody
    && signaturesMatch(signature, generateExpectedSignature(canonicalBody, ts, secretKey))
  ) {
    return;
  }

  throwErr('INVALID_SIGNATURE', 'HMAC signature is invalid');
}

export interface HandleWebhookOptions {
  /** Falls back to PROOFAGE_SECRET_KEY env var. */
  secretKey?: string;
  /** Falls back to PROOFAGE_API_KEY env var. */
  apiKey?: string;
  /** Seconds. Falls back to PROOFAGE_WEBHOOK_TOLERANCE env var, then 300. */
  tolerance?: number;
  /**
   * A larger body is refused as `PAYLOAD_TOO_LARGE` (`webhookHandler()` answers 413) before any
   * hashing, and is not read past this size. Default 1 MiB (`DEFAULT_WEBHOOK_MAX_BODY_BYTES`).
   */
  maxBodyBytes?: number;
}

export interface HandleWebhookResult {
  verified: boolean;
  payload: WebhookPayload | null;
  /**
   * The event, set when `verified` and the body is a JSON object; null otherwise. A signed body
   * that is valid JSON but not an object is `verified` with `error` starting `INVALID_PAYLOAD:`.
   */
  delivery: WebhookDelivery | null;
  error: string | null;
}

/**
 * High-level webhook handler: verify HMAC + parse payload in one call.
 * Works with any framework that gives you a standard `Request` object (Next.js, Hono, Cloudflare Workers, etc.).
 *
 * Returns a `HandleWebhookResult` — check `verified` before processing.
 * For a "middleware-like" approach that returns a `Response` directly, use `webhookHandler()`.
 */
export async function handleWebhook(request: Request, options: HandleWebhookOptions = {}): Promise<HandleWebhookResult> {
  const requested = options.maxBodyBytes;
  const maxBodyBytes = typeof requested === 'number' && requested > 0 ? requested : DEFAULT_WEBHOOK_MAX_BODY_BYTES;
  const rawBody = await readBodyUpTo(request, maxBodyBytes);

  if (rawBody === null) {
    return { verified: false, payload: null, delivery: null, error: `${PAYLOAD_TOO_LARGE}: the webhook body is too large` };
  }

  try {
    verifyWebhookSignature({
      rawBody,
      signature: request.headers.get('x-hmac-signature'),
      timestamp: request.headers.get('x-timestamp'),
      authClient: request.headers.get('x-auth-client'),
      secretKey: options.secretKey,
      apiKey: options.apiKey,
      tolerance: options.tolerance,
    });
  } catch (e) {
    const reason = e instanceof WebhookVerificationError ? `${e.code}: ${e.message}` : 'verification failed';
    return { verified: false, payload: null, delivery: null, error: reason };
  }

  try {
    const payload = rawBody ? (JSON.parse(rawBody) as WebhookPayload) : null;
    if (rawBody && !isJsonObject(payload)) {
      // Signed and valid JSON, but not an object (null, 0, false, "", an array): not a webhook.
      return { verified: true, payload, delivery: null, error: `${INVALID_PAYLOAD}: the webhook body is not a JSON object` };
    }
    const delivery = isJsonObject(payload) ? deliveryOf(payload, headerValue(request.headers, 'x-proofage-webhook-delivery-id')) : null;
    return { verified: true, payload, delivery, error: null };
  } catch {
    return { verified: false, payload: null, delivery: null, error: 'Invalid JSON body' };
  }
}

const PAYLOAD_TOO_LARGE = 'PAYLOAD_TOO_LARGE';
const INVALID_PAYLOAD = 'INVALID_PAYLOAD';

/**
 * The body as text (UTF-8, like `request.text()`), or `null` when it is larger than `max` bytes:
 * a declared `Content-Length` over the limit is refused without reading, and a stream is read
 * no further than the first chunk that passes the limit.
 */
async function readBodyUpTo(request: Request, max: number): Promise<string | null> {
  const declared = request.headers.get('content-length')?.trim();
  if (declared !== undefined && /^[0-9]+$/.test(declared) && Number(declared) > max) {
    return null;
  }
  if (request.body === null) {
    return '';
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Drop-in webhook route handler. Verifies HMAC, parses payload, calls your callback, returns a Response.
 * If verification fails, returns 401 (413 for a body over `maxBodyBytes`). If your callback throws, returns 500.
 *
 * @example
 * // Next.js App Router — entire route in one line:
 * export const POST = webhookHandler(async (payload, delivery) => {
 *   if (delivery.event === 'data.updated') return; // corrected document fields, not a decision
 *   console.log('Verified:', payload.verification_id, payload.status);
 * });
 */
export function webhookHandler(
  onVerified: (payload: WebhookPayload, delivery: WebhookDelivery) => void | Promise<void>,
  options: HandleWebhookOptions = {},
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const result = await handleWebhook(request, options);

    if (result.verified && result.error?.startsWith(`${INVALID_PAYLOAD}:`)) {
      return new Response(null, { status: 400 });
    }

    if (!result.verified || !result.payload) {
      const status = result.error === 'Invalid JSON body'
        ? 400
        : result.error?.startsWith(`${PAYLOAD_TOO_LARGE}:`) ? 413 : 401;
      return new Response(null, { status });
    }

    if (result.delivery === null) {
      return new Response(null, { status: 400 });
    }

    try {
      await onVerified(result.payload, result.delivery);
    } catch {
      return new Response(null, { status: 500 });
    }

    return new Response(null, { status: 200 });
  };
}

/**
 * Generate webhook signature (for tests or outbound mocks). Matches `SendWebhook::generateSignature` in ProofAge.
 */
export function generateWebhookSignature(payload: Record<string, unknown>, secret: string, timestamp: number): string {
  const jsonPayload = JSON.stringify(payload);
  const signaturePayload = `${timestamp}.${jsonPayload}`;
  return hmacSha256Hex(secret, signaturePayload);
}

/** The headers of a request as a framework gives them: web `Headers`, or a plain object (Node's `IncomingMessage.headers`). */
export type WebhookHeaders = Headers | Record<string, string | string[] | null | undefined>;

export interface VerifyWebhookInput {
  /** The raw request body, exactly as received. */
  rawBody: string;
  headers: WebhookHeaders;
  /** Falls back to PROOFAGE_SECRET_KEY env var. */
  secretKey?: string;
  /** Falls back to PROOFAGE_API_KEY env var. */
  apiKey?: string;
  /** Seconds. Falls back to PROOFAGE_WEBHOOK_TOLERANCE env var, then 300. */
  tolerance?: number;
}

/** A verified webhook: what happened, to which verification, and the delivery it came in. */
export interface WebhookDelivery {
  /** `X-ProofAge-Webhook-Delivery-Id`, or null when the header is absent. Not covered by the signature. */
  deliveryId: string | null;
  verificationId: string;
  /** `status.updated` when the payload has no `event`. Dispatch on it first: `data.updated` is not a decision. */
  event: WebhookEvent;
  status: VerificationStatus;
  reason: Reason | null;
  payload: WebhookPayload;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * One header, whatever the letter case of its name, from a `Headers` or a plain object. Duplicate
 * values (an array) are read as one string joined by ", ", the way Node coalesces them, so a
 * repeated signature never matches.
 */
function headerValue(headers: WebhookHeaders, name: string): string | null {
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name);
  }
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() !== name) {
      continue;
    }
    if (typeof value === 'string') {
      return value;
    }
    if (Array.isArray(value)) {
      const strings = value.filter((v): v is string => typeof v === 'string');
      return strings.length === 0 ? null : strings.join(', ');
    }
    return null;
  }
  return null;
}

function deliveryOf(payload: WebhookPayload, rawDeliveryId: string | null): WebhookDelivery {
  const event = typeof payload.event === 'string' && payload.event !== '' ? payload.event : 'status.updated';
  return {
    deliveryId: typeof rawDeliveryId === 'string' && rawDeliveryId !== '' ? rawDeliveryId : null,
    verificationId: payload.verification_id,
    event,
    status: payload.status,
    reason: typeof payload.reason === 'string' ? payload.reason : null,
    payload,
  };
}

/**
 * Verifies a webhook and returns the event. Synchronous: it never returns a promise, so it cannot be used without its result. Throws `WebhookVerificationError` for a bad signature, timestamp or key,
 * and `INVALID_PAYLOAD` for a signed body that is not a JSON object.
 */
export function verifyWebhook(input: VerifyWebhookInput): WebhookDelivery {
  verifyWebhookSignature({
    rawBody: input.rawBody,
    signature: headerValue(input.headers, 'x-hmac-signature'),
    timestamp: headerValue(input.headers, 'x-timestamp'),
    authClient: headerValue(input.headers, 'x-auth-client'),
    secretKey: input.secretKey,
    apiKey: input.apiKey,
    tolerance: input.tolerance,
  });

  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody);
  } catch {
    parsed = undefined;
  }
  if (!isJsonObject(parsed)) {
    throw new WebhookVerificationError('INVALID_PAYLOAD', 'The webhook body is not a JSON object', 400);
  }
  return deliveryOf(parsed as unknown as WebhookPayload, headerValue(input.headers, 'x-proofage-webhook-delivery-id'));
}

export interface BuildSignedWebhookInput {
  payload: WebhookPayload | Record<string, unknown>;
  secretKey: string;
  apiKey: string;
  /** Unix seconds. Defaults to now. */
  timestamp?: number;
  /** Defaults to a new UUID v4. */
  deliveryId?: string;
}

export interface SignedWebhook {
  body: string;
  headers: Record<string, string>;
}

/** For tests: the request ProofAge would send for `payload`. The signature covers exactly the bytes of `body`. */
export function buildSignedWebhook(input: BuildSignedWebhookInput): SignedWebhook {
  const body = JSON.stringify(input.payload);
  const timestamp = input.timestamp ?? Math.floor(Date.now() / 1000);
  return {
    body,
    headers: {
      'Content-Type': 'application/json',
      'X-HMAC-Signature': generateExpectedSignature(body, timestamp, input.secretKey),
      'X-Timestamp': String(timestamp),
      'X-Auth-Client': input.apiKey,
      'X-ProofAge-Webhook-Delivery-Id': input.deliveryId ?? randomUuid(),
    },
  };
}
