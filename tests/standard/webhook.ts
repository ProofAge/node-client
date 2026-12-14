import { createHmac } from 'node:crypto';
import { expect, vi } from 'vitest';
import { buildSignedWebhook, isFinal, reasonInfo, verifyWebhook, WebhookVerificationError } from '../../src/index.js';
import { kindOf } from './harness.js';

interface WebhookFile {
  secret: string;
  api_key: string;
  tolerance: number;
}

interface VerifyCase {
  now: number;
  tolerance?: number;
  headers: Record<string, string>;
  body: string;
  expect: {
    valid: boolean;
    via?: 'raw' | 'canonical';
    code?: string;
    event?: { verification_id: string; event: string; status: string; reason: string | null; delivery_id: string | null };
    unknown?: Array<'event' | 'status' | 'reason'>;
  };
}

export function runWebhookVerify(c: VerifyCase, file: WebhookFile): void {
  vi.useFakeTimers({ toFake: ['Date'], now: c.now * 1000 });
  try {
    const verify = () =>
      verifyWebhook({
        rawBody: c.body,
        headers: c.headers,
        secretKey: file.secret,
        apiKey: file.api_key,
        tolerance: c.tolerance ?? file.tolerance,
      });

    if (!c.expect.valid) {
      let error: unknown;
      try {
        verify();
      } catch (e) {
        error = e;
      }
      expect(error, 'the webhook must be refused').toBeInstanceOf(WebhookVerificationError);
      expect(kindOf(error)).toBe('webhook_verification');
      expect((error as WebhookVerificationError).code).toBe(c.expect.code);
      return;
    }

    const delivery = verify();
    const want = c.expect.event!;
    expect(delivery.verificationId).toBe(want.verification_id);
    expect(delivery.event).toBe(want.event);
    expect(delivery.status).toBe(want.status);
    expect(delivery.reason).toBe(want.reason);
    expect(delivery.deliveryId).toBe(want.delivery_id);

    // Reading a value this SDK version does not know must not throw, and the plain string stays.
    const unknown = c.expect.unknown ?? [];
    expect(reasonInfo(delivery.reason) === null).toBe(delivery.reason === null || unknown.includes('reason'));
    expect(() => isFinal(delivery.status)).not.toThrow();
    if (unknown.includes('status')) {
      expect(isFinal(delivery.status)).toBe(false);
    }
  } finally {
    vi.useRealTimers();
  }
}

interface SignCase {
  payload: Record<string, unknown>;
  timestamp: number;
  delivery_id?: string;
}

export function runWebhookSign(c: SignCase, file: WebhookFile): void {
  const signed = buildSignedWebhook({
    payload: c.payload,
    secretKey: file.secret,
    apiKey: file.api_key,
    timestamp: c.timestamp,
    ...(c.delivery_id === undefined ? {} : { deliveryId: c.delivery_id }),
  });

  expect(JSON.parse(signed.body)).toEqual(c.payload);
  expect(signed.headers['X-HMAC-Signature']).toBe(createHmac('sha256', file.secret).update(`${c.timestamp}.${signed.body}`).digest('hex'));
  expect(signed.headers['X-Timestamp']).toBe(String(c.timestamp));
  expect(signed.headers['X-Auth-Client']).toBe(file.api_key);
  if (c.delivery_id === undefined) {
    expect(signed.headers['X-ProofAge-Webhook-Delivery-Id']).toBeTruthy();
  } else {
    expect(signed.headers['X-ProofAge-Webhook-Delivery-Id']).toBe(c.delivery_id);
  }

  vi.useFakeTimers({ toFake: ['Date'], now: c.timestamp * 1000 });
  try {
    const delivery = verifyWebhook({ rawBody: signed.body, headers: signed.headers, secretKey: file.secret, apiKey: file.api_key });
    expect(delivery.deliveryId).toBe(signed.headers['X-ProofAge-Webhook-Delivery-Id']);
  } finally {
    vi.useRealTimers();
  }
}
