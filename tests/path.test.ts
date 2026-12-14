import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProofAgeClient } from '../src/index.js';

const NOW = 1795049078000;
const client = () => new ProofAgeClient({ apiKey: 'pk', secretKey: 'sk', baseUrl: 'https://api.test.com', retryAttempts: 1, clock: () => NOW });

function fakeFetch() {
  const spy = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', spy);
  return spy;
}

function urlOf(spy: ReturnType<typeof vi.fn>, index = 0): string {
  return (spy.mock.calls[index] as unknown as [string])[0];
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('path parameters', () => {
  it.each(['', '.', '..'])('find(%j) is refused and sends nothing', async (id) => {
    const spy = fakeFetch();
    await expect(client().verifications().find(id)).rejects.toThrow(TypeError);
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses a dot id for a resource method too, and keeps the old message for a missing one', async () => {
    const spy = fakeFetch();
    await expect(client().verifications('..').get()).rejects.toThrow(TypeError);
    await expect(client().verifications().get()).rejects.toThrow('Verification ID is required');
    expect(spy).not.toHaveBeenCalled();
  });

  it('an empty or dot media id, and an empty or dot subscription id, are refused and send nothing', async () => {
    const spy = fakeFetch();
    for (const id of ['', '.', '..']) {
      await expect(client().verifications('v1').downloadMedia(id)).rejects.toThrow(TypeError);
      await expect(client().webhookSubscriptions().delete(id)).rejects.toThrow(TypeError);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("encodes ! ' ( ) * as the app's signer does", async () => {
    const spy = fakeFetch();
    await client().verifications().find("a!'()*b");
    expect(urlOf(spy)).toBe('https://api.test.com/v1/verifications/a%21%27%28%29%2Ab');
  });

  it('an id that is already percent-encoded is encoded again, so it cannot become a dot segment', async () => {
    const spy = fakeFetch();
    await client().verifications().find('%2e%2e');
    expect(urlOf(spy)).toBe('https://api.test.com/v1/verifications/%252e%252e');
  });

  it('text that cannot be encoded (a lone surrogate) is refused with a TypeError', async () => {
    const spy = fakeFetch();
    await expect(client().verifications().find('a\uD800')).rejects.toThrow(TypeError);
    expect(spy).not.toHaveBeenCalled();
  });

  it('every method that takes the verification id encodes it', async () => {
    const spy = fakeFetch();
    const v = client().verifications('a/b');
    const calls: Array<() => Promise<unknown>> = [
      () => v.get(),
      () => v.acceptConsent({ text_sha256: 'x', url: 'https://example.com' } as never),
      () => v.uploadMedia({ type: 'selfie', file: new Uint8Array([1]) } as never),
      () => v.submit(),
      () => v.document(),
      () => v.estimation(),
      () => v.setTestOutcome({ status: 'approved' }),
      () => v.erasePersonalData({ reason_code: 'test_data' }),
      () => v.blockFace({}),
      () => v.downloadMedia('m'),
    ];
    for (const make of calls) {
      await make();
    }
    expect(spy).toHaveBeenCalledTimes(calls.length);
    for (let i = 0; i < calls.length; i++) {
      expect(urlOf(spy, i)).toContain('/verifications/a%2Fb');
      expect(urlOf(spy, i)).not.toContain('/a/b');
    }
  });

  it('a subscription id is encoded', async () => {
    const spy = fakeFetch();
    await client().webhookSubscriptions().delete('a/b');
    expect(urlOf(spy)).toBe('https://api.test.com/v1/webhook-subscriptions/a%2Fb');
  });
});
