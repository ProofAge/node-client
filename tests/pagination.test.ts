import { afterEach, describe, expect, it, vi } from 'vitest';
import { PermissionError, ProofAgeClient, ProofAgeError } from '../src/index.js';
import type { Verification } from '../src/index.js';

const client = () =>
  new ProofAgeClient({ apiKey: 'pk', secretKey: 'sk', baseUrl: 'https://api.test.com', retryAttempts: 1, clock: () => 1795049078000 });

const page = (ids: string[], next: string | null) =>
  new Response(JSON.stringify({ data: ids.map((id) => ({ id })), next_cursor: next }), { status: 200 });

function stub(...answers: Array<Response | (() => Response)>) {
  const spy = vi.fn();
  for (const a of answers) {
    spy.mockImplementationOnce(async () => (typeof a === 'function' ? a() : a));
  }
  vi.stubGlobal('fetch', spy);
  return spy;
}

const urls = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.map((c) => new URL((c as unknown as [string])[0]));

async function collect(iterator: AsyncIterable<Verification>): Promise<string[]> {
  const ids: string[] = [];
  for await (const v of iterator) {
    ids.push(v.id);
  }
  return ids;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('listAll', () => {
  it('stops with a ProofAgeError when the API repeats a cursor', async () => {
    const spy = stub(page(['a'], 'c1'), page(['b'], 'c1'));
    const seen: string[] = [];
    let error: unknown;
    try {
      for await (const v of client().verifications().listAll()) {
        seen.push(v.id);
      }
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ProofAgeError);
    expect((error as ProofAgeError).message).toContain('same next_cursor');
    expect(seen).toEqual(['a', 'b']);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('stops when a cursor comes back after a detour', async () => {
    const spy = stub(page(['a'], 'c1'), page(['b'], 'c2'), page(['c'], 'c1'));
    await expect(collect(client().verifications().listAll())).rejects.toThrow(ProofAgeError);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('seeds the cursors seen with the one it starts from: A to B to A yields A once', async () => {
    const spy = stub(page(['x'], 'B'), page(['y'], 'A'));
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const v of client().verifications().listAll({ cursor: 'A' })) {
          seen.push(v.id);
        }
      })(),
    ).rejects.toThrow(ProofAgeError);
    expect(seen).toEqual(['x', 'y']);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('follows a cursor on an empty page', async () => {
    const spy = stub(page([], 'c2'), page(['v1'], null));
    expect(await collect(client().verifications().listAll())).toEqual(['v1']);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('starts from a cursor it is given', async () => {
    const spy = stub(page(['v9'], null));
    expect(await collect(client().verifications().listAll({ cursor: 'start-here', status: 'approved' }))).toEqual(['v9']);
    const query = urls(spy)[0]!.searchParams;
    expect([query.get('cursor'), query.get('status')]).toEqual(['start-here', 'approved']);
  });

  it('ends on a null page', async () => {
    const spy = stub(new Response(null, { status: 200 }));
    expect(await collect(client().verifications().listAll())).toEqual([]);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('an error on a later page reaches the consumer after the first page was yielded', async () => {
    const spy = stub(page(['a', 'b'], 'c2'), new Response(JSON.stringify({ error: { code: 'WORKSPACE_SUSPENDED', message: 'no' } }), { status: 403 }));
    const seen: string[] = [];
    let error: unknown;
    try {
      for await (const v of client().verifications().listAll()) {
        seen.push(v.id);
      }
    } catch (e) {
      error = e;
    }
    expect(seen).toEqual(['a', 'b']);
    expect(error).toBeInstanceOf(PermissionError);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('sends the same filters on every page, joining an array of statuses', async () => {
    const spy = stub(page(['a'], 'c2'), page(['b'], null));
    await collect(client().verifications().listAll({ status: ['approved', 'declined'], external_id: 'u 1', limit: 5 }));
    for (const url of urls(spy)) {
      expect(url.searchParams.get('status')).toBe('approved,declined');
      expect(url.searchParams.get('external_id')).toBe('u 1');
      expect(url.searchParams.get('limit')).toBe('5');
    }
    expect(urls(spy)[1]!.searchParams.get('cursor')).toBe('c2');
  });

  it('breaking out of the loop sends no further request', async () => {
    const spy = stub(page(['a', 'b'], 'c2'), page(['c'], null));
    for await (const v of client().verifications().listAll()) {
      expect(v.id).toBe('a');
      break;
    }
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
