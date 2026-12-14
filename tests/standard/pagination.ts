import { expect, vi } from 'vitest';
import { ProofAgeClient } from '../../src/index.js';
import type { ListVerificationsParams } from '../../src/index.js';
import { BASE_URL, FIXTURE_API_KEY, FIXTURE_CLOCK_MS, fakeTransport } from './harness.js';

interface PaginationFile {
  item_template: Record<string, unknown>;
  secret?: string;
}

interface PaginationCase {
  params: Record<string, string>;
  pages: Array<{ ids: string[]; next_cursor: string | null }>;
  take: number | null;
  expect: { ids: string[]; queries: Array<Record<string, string>> };
}

export async function runPaginationIterate(c: PaginationCase, file: PaginationFile): Promise<void> {
  const { requests } = fakeTransport(
    c.pages.map((page) => ({
      response: {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          data: page.ids.map((id) => ({ ...file.item_template, id })),
          next_cursor: page.next_cursor,
        }),
      },
    })),
  );
  const client = new ProofAgeClient({
    apiKey: FIXTURE_API_KEY,
    secretKey: file.secret ?? 'vector-secret-2026',
    baseUrl: BASE_URL,
    retryAttempts: 1,
    clock: () => FIXTURE_CLOCK_MS,
  });

  // The fixture writes every value as a string; `limit` is the integer this SDK takes.
  const { limit, ...rest } = c.params;
  const params: ListVerificationsParams = { ...rest, ...(limit === undefined ? {} : { limit: Number(limit) }) };

  const ids: string[] = [];
  if (c.take === null || c.take > 0) {
    for await (const verification of client.verifications().listAll(params)) {
      ids.push(verification.id);
      if (c.take !== null && ids.length >= c.take) {
        break;
      }
    }
  }

  expect(ids).toEqual(c.expect.ids);
  expect(requests).toHaveLength(c.expect.queries.length);
  requests.forEach((request, i) => {
    expect(request.query, `query of request ${i + 1}`).toEqual(c.expect.queries[i]);
  });
  vi.unstubAllGlobals();
}
