import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { ProofAgeClient } from '../src/client.js';
import { reasonInfo } from '../src/reasons.js';
import type { ExpectedDetails, WebhookPayload } from '../src/types.js';
import { buildSignedWebhook, verifyWebhook } from '../src/webhook.js';

const block: ExpectedDetails = {
  result: 'mismatch',
  fields: {
    first_name: { result: 'match', expected: 'Jane', document: 'JANE' },
    last_name: { result: 'mismatch', expected: 'Smith', document: 'DOE' },
  },
};

const client = () =>
  new ProofAgeClient({ apiKey: 'pk_test_example', secretKey: 'sk_test_example', baseUrl: 'https://api.example.test' });

const reply = (body: unknown, status = 200) => vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

describe('expected details', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the field with a new verification', async () => {
    const spy = reply({ id: '0192a3b4-c5d6-7e8f-9a0b-1c2d3e4f5a6b' }, 201);
    vi.stubGlobal('fetch', spy);

    const expected_details = { first_name: 'Jane', last_name: 'Smith', date_of_birth: '2001-02-03' };
    await client().verifications().create({ expected_details });

    const [, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ expected_details });
  });

  it('reads the block and the reason from a verification', async () => {
    vi.stubGlobal('fetch', reply({ id: 'v1', status: 'review', reason: 'expected_details.name.mismatch', expected_details: block }));

    const verification = (await client().verifications('v1').get())!;

    expect(verification.expected_details).toEqual(block);
    expect(reasonInfo(verification.reason)?.outcome).toBe('review');
    expectTypeOf(verification.expected_details).toEqualTypeOf<ExpectedDetails | undefined>();
  });

  it('reads the block from a webhook', () => {
    const signed = buildSignedWebhook({
      payload: {
        verification_id: 'v1',
        event: 'status.updated',
        status: 'review',
        external_id: null,
        external_metadata: null,
        reason: 'expected_details.name.mismatch',
        timestamp: '2026-11-19T00:44:38+00:00',
        expected_details: block,
      } satisfies WebhookPayload,
      apiKey: 'pk_test_example',
      secretKey: 'sk_test_example',
    });

    const delivery = verifyWebhook({ rawBody: signed.body, headers: signed.headers, apiKey: 'pk_test_example', secretKey: 'sk_test_example' });

    expect(delivery.payload.expected_details).toEqual(block);
  });
});
