import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { hmacSha256Hex } from '../src/crypto.js';
import { ProofAgeError, WebhookVerificationError } from '../src/errors.js';
import {
  buildSignedWebhook,
  generateWebhookSignature,
  handleWebhook,
  verifyWebhook,
  verifyWebhookSignature,
  webhookHandler,
} from '../src/webhook.js';

describe('verifyWebhookSignature', () => {
  const secretKey = 'sk_test_12345678901234567890123456789012345678901234567890';
  const apiKey = 'pk_test_12345678901234567890123456789012345678901234567890';

  afterEach(() => {
    vi.useRealTimers();
  });

  it('accepts a valid signature', () => {
    const payload = {
      verification_id: 'ver-1',
      status: 'approved',
      timestamp: '2025-01-01T00:00:00.000000Z',
    };
    const rawBody = JSON.stringify(payload);
    const ts = Math.floor(Date.now() / 1000);
    const signature = generateWebhookSignature(payload, secretKey, ts);

    expect(() =>
      verifyWebhookSignature({
        rawBody,
        signature,
        timestamp: ts,
        authClient: apiKey,
        secretKey,
        apiKey,
        tolerance: 300,
      }),
    ).not.toThrow();
  });

  it('accepts equivalent JSON with unicode escaping', () => {
    const payload = {
      verification_id: 'ver-escaped-unicode',
      status: 'approved',
      external_id: 'user_123',
      external_metadata: {
        name: 'Sample profile £ with unicode-ready metadata',
        email: 'webhook-sample@example.test',
        country_code: null,
      },
      reason: null,
      timestamp: '2026-05-01T07:32:27+00:00',
    };
    const rawBody = '{"verification_id":"ver-escaped-unicode","status":"approved","external_id":"user_123","external_metadata":{"name":"Sample profile \\u00a3 with unicode-ready metadata","email":"webhook-sample@example.test","country_code":null},"reason":null,"timestamp":"2026-05-01T07:32:27+00:00"}';
    const ts = Math.floor(Date.now() / 1000);
    const signature = generateWebhookSignature(payload, secretKey, ts);

    expect(() =>
      verifyWebhookSignature({
        rawBody,
        signature,
        timestamp: ts,
        authClient: apiKey,
        secretKey,
        apiKey,
        tolerance: 300,
      }),
    ).not.toThrow();
  });

  it('accepts string timestamp', () => {
    const rawBody = '{"ok":true}';
    const ts = Math.floor(Date.now() / 1000);
    const signature = generateWebhookSignature({ ok: true }, secretKey, ts);

    expect(() =>
      verifyWebhookSignature({
        rawBody,
        signature,
        timestamp: String(ts),
        authClient: apiKey,
        secretKey,
        apiKey,
      }),
    ).not.toThrow();
  });

  it('rejects wrong signature', () => {
    const rawBody = '{"verification_id":"x"}';
    const ts = Math.floor(Date.now() / 1000);

    expect(() =>
      verifyWebhookSignature({
        rawBody,
        signature: 'deadbeef',
        timestamp: ts,
        authClient: apiKey,
        secretKey,
        apiKey,
      }),
    ).toThrow(WebhookVerificationError);
  });

  it('rejects missing signature header', () => {
    try {
      verifyWebhookSignature({
        rawBody: '{}',
        signature: null,
        timestamp: '1',
        authClient: apiKey,
        secretKey,
        apiKey,
      });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(WebhookVerificationError);
      expect((e as WebhookVerificationError).code).toBe('MISSING_SIGNATURE');
    }
  });

  it('rejects missing timestamp header', () => {
    try {
      verifyWebhookSignature({
        rawBody: '{}',
        signature: 'abc',
        timestamp: null,
        authClient: apiKey,
        secretKey,
        apiKey,
      });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(WebhookVerificationError);
      expect((e as WebhookVerificationError).code).toBe('MISSING_TIMESTAMP');
    }
  });

  it('rejects missing auth client header', () => {
    try {
      verifyWebhookSignature({
        rawBody: '{}',
        signature: 'abc',
        timestamp: '1',
        authClient: null,
        secretKey,
        apiKey,
      });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(WebhookVerificationError);
      expect((e as WebhookVerificationError).code).toBe('MISSING_AUTH_CLIENT');
    }
  });

  it('rejects invalid auth client', () => {
    const rawBody = '{}';
    const ts = Math.floor(Date.now() / 1000);
    const signature = generateWebhookSignature({}, secretKey, ts);

    try {
      verifyWebhookSignature({
        rawBody,
        signature,
        timestamp: ts,
        authClient: 'wrong-key',
        secretKey,
        apiKey,
      });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(WebhookVerificationError);
      expect((e as WebhookVerificationError).code).toBe('INVALID_AUTH_CLIENT');
    }
  });

  it('rejects missing secretKey/apiKey config', () => {
    try {
      verifyWebhookSignature({
        rawBody: '{}',
        signature: 'abc',
        timestamp: '1',
        authClient: 'x',
        secretKey: undefined,
        apiKey: undefined,
      });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(WebhookVerificationError);
      expect((e as WebhookVerificationError).code).toBe('CONFIGURATION_ERROR');
      expect((e as WebhookVerificationError).httpStatus).toBe(418);
    }
  });

  it('rejects expired timestamp (TIMESTAMP_TOO_OLD)', () => {
    const oldTs = Math.floor(Date.now() / 1000) - 600;
    const rawBody = '{}';
    const signature = generateWebhookSignature({}, secretKey, oldTs);

    try {
      verifyWebhookSignature({
        rawBody,
        signature,
        timestamp: oldTs,
        authClient: apiKey,
        secretKey,
        apiKey,
        tolerance: 300,
      });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(WebhookVerificationError);
      expect((e as WebhookVerificationError).code).toBe('TIMESTAMP_TOO_OLD');
    }
  });

  it('respects custom tolerance=0', () => {
    const ts = Math.floor(Date.now() / 1000) - 1;
    const rawBody = '{}';
    const signature = generateWebhookSignature({}, secretKey, ts);

    expect(() =>
      verifyWebhookSignature({
        rawBody,
        signature,
        timestamp: ts,
        authClient: apiKey,
        secretKey,
        apiKey,
        tolerance: 0,
      }),
    ).toThrow(WebhookVerificationError);
  });

  it.each([Number.NaN, -1])('keeps the 300 s window when tolerance is %s', (tolerance) => {
    const ts = Math.floor(Date.now() / 1000) - 3600;
    const signature = generateWebhookSignature({}, secretKey, ts);

    expect(() =>
      verifyWebhookSignature({ rawBody: '{}', signature, timestamp: ts, authClient: apiKey, secretKey, apiKey, tolerance }),
    ).toThrow(expect.objectContaining({ code: 'TIMESTAMP_TOO_OLD' }));
  });

  it('refuses a signature that is not a string (a repeated header) as INVALID_SIGNATURE', () => {
    const ts = Math.floor(Date.now() / 1000);

    expect(() =>
      verifyWebhookSignature({
        rawBody: '{}',
        signature: Array.from({ length: 64 }, () => 'a') as never,
        timestamp: ts,
        authClient: apiKey,
        secretKey,
        apiKey,
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_SIGNATURE' }));
  });

  it('resolves keys from process.env when omitted', () => {
    process.env.PROOFAGE_API_KEY = apiKey;
    process.env.PROOFAGE_SECRET_KEY = secretKey;

    try {
      const rawBody = '{"ok":true}';
      const ts = Math.floor(Date.now() / 1000);
      const signature = generateWebhookSignature({ ok: true }, secretKey, ts);

      expect(() =>
        verifyWebhookSignature({ rawBody, signature, timestamp: ts, authClient: apiKey }),
      ).not.toThrow();
    } finally {
      delete process.env.PROOFAGE_API_KEY;
      delete process.env.PROOFAGE_SECRET_KEY;
    }
  });

  it('resolves tolerance from PROOFAGE_WEBHOOK_TOLERANCE env', () => {
    process.env.PROOFAGE_WEBHOOK_TOLERANCE = '0';

    try {
      const ts = Math.floor(Date.now() / 1000) - 1;
      const rawBody = '{}';
      const signature = generateWebhookSignature({}, secretKey, ts);

      expect(() =>
        verifyWebhookSignature({ rawBody, signature, timestamp: ts, authClient: apiKey, secretKey, apiKey }),
      ).toThrow(WebhookVerificationError);
    } finally {
      delete process.env.PROOFAGE_WEBHOOK_TOLERANCE;
    }
  });
});

describe('handleWebhook', () => {
  const secretKey = 'sk_test_12345678901234567890123456789012345678901234567890';
  const apiKey = 'pk_test_12345678901234567890123456789012345678901234567890';

  function buildRequest(payload: Record<string, unknown>): Request {
    const rawBody = JSON.stringify(payload);
    const ts = Math.floor(Date.now() / 1000);
    const signature = generateWebhookSignature(payload, secretKey, ts);

    return new Request('http://localhost/webhook', {
      method: 'POST',
      headers: {
        'x-hmac-signature': signature,
        'x-timestamp': String(ts),
        'x-auth-client': apiKey,
        'content-type': 'application/json',
      },
      body: rawBody,
    });
  }

  it('returns verified payload for valid request', async () => {
    const req = buildRequest({ verification_id: 'v1', status: 'approved', timestamp: '2025-01-01T00:00:00Z' });
    const result = await handleWebhook(req, { secretKey, apiKey });

    expect(result.verified).toBe(true);
    expect(result.payload?.verification_id).toBe('v1');
    expect(result.error).toBeNull();
  });

  it('returns a typed document on a webhook that carries one', async () => {
    const req = buildRequest({
      verification_id: 'v1',
      status: 'approved',
      timestamp: '2025-01-01T00:00:00Z',
      document: {
        type: 'passport',
        issuing_country: 'DE',
        fields: {
          first_name: 'ÉLODIE',
          middle_name: null,
          last_name: 'DOE',
          date_of_birth: '1990-04-12',
          gender: 'F',
          nationality: null,
          place_of_birth: 'BERLIN',
          address: '1 Main St\n10115 BERLIN',
          document_number: 'X1234567',
          issue_date: null,
          expiry_date: '2030-04-30',
        },
      },
    });
    const result = await handleWebhook(req, { secretKey, apiKey });

    expect(result.verified).toBe(true);
    expect(result.payload?.document?.type).toBe('passport');
    expect(result.payload?.document?.fields.first_name).toBe('ÉLODIE');
    expect(result.payload?.document?.fields.address).toBe('1 Main St\n10115 BERLIN');
  });

  it('parses an age webhook with the KYC-only keys absent and one without a document', async () => {
    const age = await handleWebhook(
      buildRequest({
        verification_id: 'v1',
        status: 'approved',
        timestamp: '2025-01-01T00:00:00Z',
        document: {
          type: 'id',
          issuing_country: 'FR',
          fields: { first_name: 'JEAN', last_name: 'MARTIN', date_of_birth: null, document_number: 'X1' },
        },
      }),
      { secretKey, apiKey },
    );
    const old = await handleWebhook(
      buildRequest({ verification_id: 'v1', status: 'approved', timestamp: '2025-01-01T00:00:00Z' }),
      { secretKey, apiKey },
    );

    expect(age.payload?.document?.fields).not.toHaveProperty('gender');
    expect(age.payload?.document?.fields.date_of_birth).toBeNull();
    expect(old.verified).toBe(true);
    expect(old.payload?.document).toBeUndefined();
  });

  it('parses a data.updated webhook: current status, corrected document, changed_fields', async () => {
    const result = await handleWebhook(
      buildRequest({
        verification_id: 'v1',
        event: 'data.updated',
        status: 'approved',
        external_id: 'user_1',
        external_metadata: null,
        reason: null,
        timestamp: '2026-10-08T09:30:00+00:00',
        document: {
          type: 'id',
          issuing_country: 'FR',
          issuing_subdivision: null,
          fields: { first_name: 'JEAN', last_name: 'MARTIN', date_of_birth: '1988-02-11', document_number: 'X1' },
        },
        changed_fields: ['date_of_birth'],
      }),
      { secretKey, apiKey },
    );

    expect(result.verified).toBe(true);
    expect(result.payload?.event).toBe('data.updated');
    expect(result.payload?.status).toBe('approved');
    expect(result.payload?.changed_fields).toEqual(['date_of_birth']);
    expect(result.payload?.document?.fields.date_of_birth).toBe('1988-02-11');
  });

  it('leaves event undefined on a body without it, which means status.updated', async () => {
    const result = await handleWebhook(
      buildRequest({ verification_id: 'v1', status: 'approved', timestamp: '2025-01-01T00:00:00Z' }),
      { secretKey, apiKey },
    );

    expect(result.payload?.event).toBeUndefined();
    expect(result.payload?.changed_fields).toBeUndefined();
  });

  it('parses a webhook subscription delivery without the personal data', async () => {
    // A subscription created without include_document_data receives no document, no
    // fingerprint_signals and no manual_moderation.performed_by.
    const result = await handleWebhook(
      buildRequest({
        verification_id: 'v1',
        event: 'status.updated',
        status: 'declined',
        external_id: 'user_1',
        external_metadata: null,
        reason: 'document.face.mismatch',
        timestamp: '2026-10-08T09:30:00+00:00',
        manual_moderation: { action: 'decline', reason: 'Face does not match', source: 'tenant_admin' },
      }),
      { secretKey, apiKey },
    );

    expect(result.verified).toBe(true);
    expect(result.payload?.document).toBeUndefined();
    expect(result.payload?.fingerprint_signals).toBeUndefined();
    expect(result.payload?.manual_moderation?.action).toBe('decline');
    expect(result.payload?.manual_moderation?.performed_by).toBeUndefined();
  });

  it('returns error for invalid signature', async () => {
    const req = new Request('http://localhost/webhook', {
      method: 'POST',
      headers: {
        'x-hmac-signature': 'wrong',
        'x-timestamp': String(Math.floor(Date.now() / 1000)),
        'x-auth-client': apiKey,
      },
      body: '{}',
    });

    const result = await handleWebhook(req, { secretKey, apiKey });
    expect(result.verified).toBe(false);
    expect(result.error).toContain('INVALID_SIGNATURE');
  });

  it('returns error for missing headers', async () => {
    const req = new Request('http://localhost/webhook', { method: 'POST', body: '{}' });
    const result = await handleWebhook(req, { secretKey, apiKey });
    expect(result.verified).toBe(false);
  });
});

describe('webhookHandler', () => {
  const secretKey = 'sk_test_12345678901234567890123456789012345678901234567890';
  const apiKey = 'pk_test_12345678901234567890123456789012345678901234567890';

  function buildRequest(payload: Record<string, unknown>): Request {
    const rawBody = JSON.stringify(payload);
    const ts = Math.floor(Date.now() / 1000);
    const signature = generateWebhookSignature(payload, secretKey, ts);

    return new Request('http://localhost/webhook', {
      method: 'POST',
      headers: {
        'x-hmac-signature': signature,
        'x-timestamp': String(ts),
        'x-auth-client': apiKey,
        'content-type': 'application/json',
      },
      body: rawBody,
    });
  }

  it('returns 200 on valid webhook', async () => {
    const handler = webhookHandler(async () => {}, { secretKey, apiKey });
    const res = await handler(buildRequest({ verification_id: 'v1', status: 'approved', timestamp: '2025-01-01T00:00:00Z' }));

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it('returns 401 on invalid signature', async () => {
    const handler = webhookHandler(async () => {}, { secretKey, apiKey });
    const req = new Request('http://localhost/wh', {
      method: 'POST',
      headers: { 'x-hmac-signature': 'bad', 'x-timestamp': '1', 'x-auth-client': apiKey },
      body: '{}',
    });

    const res = await handler(req);
    expect(res.status).toBe(401);
  });

  it('calls onVerified with parsed payload', async () => {
    const spy = vi.fn();
    const handler = webhookHandler(spy, { secretKey, apiKey });
    await handler(buildRequest({ verification_id: 'v2', status: 'declined', timestamp: '2025-01-01T00:00:00Z' }));

    expect(spy).toHaveBeenCalledOnce();
    expect(spy.mock.calls[0][0].verification_id).toBe('v2');
  });

  it('returns 500 when onVerified throws', async () => {
    const handler = webhookHandler(
      async () => { throw new Error('oops'); },
      { secretKey, apiKey },
    );

    const res = await handler(buildRequest({ verification_id: 'v1', status: 'approved', timestamp: '2025-01-01T00:00:00Z' }));
    expect(res.status).toBe(500);
  });
});

describe('webhook size limits', () => {
  const secretKey = 'sk_test_12345678901234567890123456789012345678901234567890';
  const apiKey = 'pk_test_12345678901234567890123456789012345678901234567890';

  /** A body whose raw bytes differ from JSON.stringify(JSON.parse(body)), signed over that re-encoding. */
  function reencodedBody(fillerChars: number): { rawBody: string; signature: string; ts: number } {
    const rawBody = `{"verification_id":"v1","status":"approved","note":"\\u00e9${'x'.repeat(fillerChars)}"}`;
    const ts = Math.floor(Date.now() / 1000);
    const signature = generateWebhookSignature(JSON.parse(rawBody) as Record<string, unknown>, secretKey, ts);
    return { rawBody, signature, ts };
  }

  function signedRequest(rawBody: string, headers: Record<string, string> = {}): Request {
    const ts = Math.floor(Date.now() / 1000);
    const signature = generateWebhookSignature(JSON.parse(rawBody) as Record<string, unknown>, secretKey, ts);
    return new Request('http://localhost/webhook', {
      method: 'POST',
      headers: { 'x-hmac-signature': signature, 'x-timestamp': String(ts), 'x-auth-client': apiKey, ...headers },
      body: rawBody,
    });
  }

  it('still accepts a re-encoded body up to 128 KiB', () => {
    const { rawBody, signature, ts } = reencodedBody(1000);
    expect(() => verifyWebhookSignature({ rawBody, signature, timestamp: ts, authClient: apiKey, secretKey, apiKey })).not.toThrow();
  });

  it('checks a body over 128 KiB against its raw bytes only, never re-encoding it', () => {
    const { rawBody, signature, ts } = reencodedBody(128 * 1024);
    const parse = vi.spyOn(JSON, 'parse');
    try {
      expect(() => verifyWebhookSignature({ rawBody, signature, timestamp: ts, authClient: apiKey, secretKey, apiKey }))
        .toThrow(expect.objectContaining({ code: 'INVALID_SIGNATURE' }));
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });

  it('counts the 128 KiB in UTF-8 bytes, not in characters', () => {
    // 50 000 three-byte characters: under 128 Ki characters, over 128 KiB.
    const { rawBody, signature, ts } = reencodedBody(0);
    const wide = rawBody.replace('"}', `${'€'.repeat(50_000)}"}`);
    const wideSignature = generateWebhookSignature(JSON.parse(wide) as Record<string, unknown>, secretKey, ts);
    expect(signature).not.toBe(wideSignature);
    expect(() => verifyWebhookSignature({ rawBody: wide, signature: wideSignature, timestamp: ts, authClient: apiKey, secretKey, apiKey }))
      .toThrow(expect.objectContaining({ code: 'INVALID_SIGNATURE' }));
  });

  it('accepts a raw-signed body over 128 KiB', () => {
    const rawBody = JSON.stringify({ verification_id: 'v1', status: 'approved', note: 'x'.repeat(200 * 1024) });
    const ts = Math.floor(Date.now() / 1000);
    const signature = generateWebhookSignature(JSON.parse(rawBody) as Record<string, unknown>, secretKey, ts);
    expect(() => verifyWebhookSignature({ rawBody, signature, timestamp: ts, authClient: apiKey, secretKey, apiKey })).not.toThrow();
  });

  it('handleWebhook refuses a body over 1 MiB by default as PAYLOAD_TOO_LARGE', async () => {
    const rawBody = JSON.stringify({ verification_id: 'v1', status: 'approved', note: 'x'.repeat(1024 * 1024) });
    const result = await handleWebhook(signedRequest(rawBody), { secretKey, apiKey });
    expect(result.verified).toBe(false);
    expect(result.error).toContain('PAYLOAD_TOO_LARGE');
  });

  it('handleWebhook takes maxBodyBytes, and a body of exactly that size passes', async () => {
    const rawBody = JSON.stringify({ verification_id: 'v1', status: 'approved' });
    const exact = await handleWebhook(signedRequest(rawBody), { secretKey, apiKey, maxBodyBytes: rawBody.length });
    expect(exact.verified).toBe(true);
    const over = await handleWebhook(signedRequest(rawBody), { secretKey, apiKey, maxBodyBytes: rawBody.length - 1 });
    expect(over.error).toContain('PAYLOAD_TOO_LARGE');
  });

  it('handleWebhook refuses a declared Content-Length over the limit without reading the body', async () => {
    const request = signedRequest('{"verification_id":"v1"}', { 'content-length': String(2 * 1024 * 1024) });
    const text = vi.spyOn(request, 'text');
    const result = await handleWebhook(request, { secretKey, apiKey });
    expect(result.error).toContain('PAYLOAD_TOO_LARGE');
    expect(text).not.toHaveBeenCalled();
    expect(request.bodyUsed).toBe(false);
  });

  it('handleWebhook stops reading a streamed body once it passes the limit', async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(64 * 1024).fill(0x20));
        if (pulled > 100) controller.close();
      },
    });
    const request = new Request('http://localhost/webhook', {
      method: 'POST',
      headers: { 'x-hmac-signature': 'x', 'x-timestamp': String(Math.floor(Date.now() / 1000)), 'x-auth-client': apiKey },
      body: stream,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    const result = await handleWebhook(request, { secretKey, apiKey, maxBodyBytes: 256 * 1024 });
    expect(result.error).toContain('PAYLOAD_TOO_LARGE');
    expect(pulled).toBeLessThan(10);
  });

  it('webhookHandler answers 413 to an oversized body', async () => {
    const handler = webhookHandler(async () => {}, { secretKey, apiKey, maxBodyBytes: 10 });
    const res = await handler(signedRequest(JSON.stringify({ verification_id: 'v1', status: 'approved' })));
    expect(res.status).toBe(413);
  });
});

describe('verifyWebhook and buildSignedWebhook', () => {
  const secretKey = 'sk_test_12345678901234567890123456789012345678901234567890';
  const apiKey = 'pk_test_12345678901234567890123456789012345678901234567890';
  const payload = { verification_id: 'v1', event: 'status.updated', status: 'approved', reason: null, timestamp: '2026-01-01T00:00:00Z' };
  const verify = (rawBody: string, headers: Record<string, string | string[] | undefined>) =>
    verifyWebhook({ rawBody, headers, secretKey, apiKey });

  function signed(body: string, extra: Record<string, string> = {}): Record<string, string> {
    const ts = Math.floor(Date.now() / 1000);
    return {
      'x-hmac-signature': hmacSha256Hex(secretKey, `${ts}.${body}`),
      'x-timestamp': String(ts),
      'x-auth-client': apiKey,
      ...extra,
    };
  }

  it.each(['[]', '"text"', 'null', '1', '', 'not json'])('a signed body %j is refused as INVALID_PAYLOAD, not a SyntaxError', (body) => {
    let error: unknown;
    try {
      verify(body, signed(body));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(WebhookVerificationError);
    expect(error).toBeInstanceOf(ProofAgeError);
    expect((error as WebhookVerificationError).code).toBe('INVALID_PAYLOAD');
    expect((error as WebhookVerificationError).httpStatus).toBe(400);
  });

  it("reads the headers of a Node IncomingMessage", () => {
    const body = JSON.stringify(payload);
    const delivery = verify(body, { ...signed(body), 'x-proofage-webhook-delivery-id': ['d-1'], host: 'example.test' });
    expect(delivery.deliveryId).toBe('d-1');
    expect(delivery.verificationId).toBe('v1');
  });

  it('reads web Headers', () => {
    const body = JSON.stringify(payload);
    const delivery = verifyWebhook({ rawBody: body, headers: new Headers(signed(body, { 'X-ProofAge-Webhook-Delivery-Id': 'd-2' })), secretKey, apiKey });
    expect(delivery.deliveryId).toBe('d-2');
  });

  it('a delivery id that is not a non-empty string is null', () => {
    const body = JSON.stringify(payload);
    expect(verify(body, { ...signed(body), 'x-proofage-webhook-delivery-id': '' }).deliveryId).toBeNull();
    expect(verify(body, signed(body)).deliveryId).toBeNull();
  });

  it('a signature repeated into an array is refused as INVALID_SIGNATURE', () => {
    const body = JSON.stringify(payload);
    const headers = signed(body);
    expect(() => verify(body, { ...headers, 'x-hmac-signature': [headers['x-hmac-signature']!, headers['x-hmac-signature']!] })).toThrow(
      expect.objectContaining({ code: 'INVALID_SIGNATURE' }),
    );
  });

  it('a payload without event is read as status.updated, and the raw payload is left as sent', () => {
    const { event: _event, ...without } = payload;
    const body = JSON.stringify(without);
    const delivery = verify(body, signed(body));
    expect(delivery.event).toBe('status.updated');
    expect(delivery.payload.event).toBeUndefined();
  });

  it('handleWebhook returns the delivery and webhookHandler passes it to the callback', async () => {
    const built = buildSignedWebhook({ payload, secretKey, apiKey, deliveryId: 'd-3' });
    const request = () => new Request('http://localhost/webhook', { method: 'POST', headers: built.headers, body: built.body });
    const result = await handleWebhook(request(), { secretKey, apiKey });
    expect(result.verified).toBe(true);
    expect(result.delivery?.deliveryId).toBe('d-3');
    expect(result.delivery?.payload).toEqual(payload);

    const seen: Array<[unknown, unknown]> = [];
    const response = await webhookHandler((p, d) => {
      seen.push([p, d.deliveryId]);
    }, { secretKey, apiKey })(request());
    expect(response.status).toBe(200);
    expect(seen).toEqual([[payload, 'd-3']]);
  });

  it('webhookHandler answers 400 to a signed body that is not a JSON object', async () => {
    const built = buildSignedWebhook({ payload: [] as never, secretKey, apiKey });
    const seen = vi.fn();
    const response = await webhookHandler(seen, { secretKey, apiKey })(
      new Request('http://localhost/webhook', { method: 'POST', headers: built.headers, body: built.body }),
    );
    expect(response.status).toBe(400);
    expect(seen).not.toHaveBeenCalled();
  });

  it.each(['[]', '"text"', 'null', '0', 'false', '""'])('webhookHandler answers 400 to a signed body %s and never calls the callback', async (body) => {
    const ts = Math.floor(Date.now() / 1000);
    const headers = signed(body);
    const seen = vi.fn();
    const response = await webhookHandler(seen, { secretKey, apiKey })(
      new Request('http://localhost/webhook', { method: 'POST', headers: { ...headers, 'x-timestamp': String(ts) }, body }),
    );
    expect(response.status).toBe(400);
    expect(seen).not.toHaveBeenCalled();
    const result = await handleWebhook(
      new Request('http://localhost/webhook', { method: 'POST', headers, body }),
      { secretKey, apiKey },
    );
    expect(result.delivery).toBeNull();
    expect(result.error).toMatch(/^INVALID_PAYLOAD:/);
  });

  it.each(['1795049078abc', '0x10', ' 12', '1e3', '-5', '1.5'])('verifyWebhookSignature refuses an X-Timestamp of %j as invalid', (timestamp) => {
    const body = JSON.stringify(payload);
    const headers = signed(body);
    expect(() =>
      verifyWebhookSignature({ rawBody: body, signature: headers['x-hmac-signature'], timestamp, authClient: apiKey, secretKey, apiKey }),
    ).toThrow(expect.objectContaining({ code: 'MISSING_TIMESTAMP' }));
  });

  it('buildSignedWebhook signs what it returns for a payload with U+2028, an emoji and a slash', () => {
    const odd = { ...payload, external_metadata: { note: 'a b 🙂 https://example.com/x' } };
    const built = buildSignedWebhook({ payload: odd, secretKey, apiKey });
    const delivery = verifyWebhook({ rawBody: built.body, headers: built.headers, secretKey, apiKey });
    expect(JSON.parse(built.body)).toEqual(odd);
    expect(delivery.payload).toEqual(odd);
    expect(built.body).toContain('https://example.com/x');
  });

  it('buildSignedWebhook makes up a UUID v4 delivery id and sets exactly the five headers', () => {
    const built = buildSignedWebhook({ payload, secretKey, apiKey, timestamp: 1795049078 });
    expect(Object.keys(built.headers).sort()).toEqual(
      ['Content-Type', 'X-Auth-Client', 'X-HMAC-Signature', 'X-ProofAge-Webhook-Delivery-Id', 'X-Timestamp'].sort(),
    );
    expect(built.headers['X-ProofAge-Webhook-Delivery-Id']).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(built.headers['X-Timestamp']).toBe('1795049078');
  });

  it('buildSignedWebhook output makes a Request that webhookHandler answers 200 to', async () => {
    const built = buildSignedWebhook({ payload, secretKey, apiKey });
    const response = await webhookHandler(() => undefined, { secretKey, apiKey })(
      new Request('http://localhost/webhook', { method: 'POST', headers: built.headers, body: built.body }),
    );
    expect(response.status).toBe(200);
  });
});
