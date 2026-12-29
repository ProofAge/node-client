import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  isApproved,
  isFinal,
  LIST_VERIFICATIONS_STATUSES,
  needsResubmission,
  REASON_CODES,
  reasonInfo,
  VERIFICATION_STATUSES,
  WEBHOOK_SUBSCRIPTION_STATUSES,
} from '../src/index.js';
import type {
  CreateWebhookSubscriptionPayload,
  ListVerificationsParams,
  Reason,
  Verification,
  WebhookPayload,
} from '../src/index.js';

const root = new URL('..', import.meta.url).pathname;
const spec = JSON.parse(readFileSync(join(root, 'openapi.json'), 'utf8'));
const facts = spec['x-proofage'] as {
  reasons: Array<{ code: string; outcome: string; scope: string }>;
  statuses: Array<{ value: string; final: boolean; filterable: boolean; subscribable: boolean }>;
};

function generator(args: string[]) {
  return spawnSync(process.execPath, [join(root, 'scripts/generate-facts.mjs'), ...args], { encoding: 'utf8' });
}

function tempSpec(change: (x: any) => void): { spec: string; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'proofage-facts-'));
  const copy = JSON.parse(JSON.stringify(spec));
  change(copy);
  writeFileSync(join(dir, 'openapi.json'), JSON.stringify(copy));
  return { spec: join(dir, 'openapi.json'), out: join(dir, 'facts.generated.ts') };
}

describe('generated reasons and statuses', () => {
  it('the generated file is what the generator writes from the bundled spec', () => {
    const result = generator(['--check']);
    expect(result.status, result.stderr).toBe(0);
  });

  it('--check fails when the generated file differs', () => {
    const t = tempSpec(() => {});
    writeFileSync(t.out, '// stale\n');
    const result = generator(['--check', '--spec', t.spec, '--out', t.out]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('run npm run generate');
  });

  it('the generator refuses a spec without x-proofage', () => {
    const t = tempSpec((s) => delete s['x-proofage']);
    const result = generator(['--spec', t.spec, '--out', t.out]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no x-proofage');
  });

  // The standard: an SDK never fails on an outcome it does not know, so a newer spec still generates.
  it('the generator keeps an outcome it does not know as it is written', () => {
    const t = tempSpec((s) => (s['x-proofage'].reasons[0].outcome = 'held'));
    const result = generator(['--spec', t.spec, '--out', t.out]);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(t.out, 'utf8')).toContain("outcome: 'held'");
  });

  it('the generator refuses a duplicate reason code and a status flag that is not a boolean', () => {
    const dup = tempSpec((s) => s['x-proofage'].reasons.push({ ...s['x-proofage'].reasons[0] }));
    expect(generator(['--spec', dup.spec, '--out', dup.out]).status).toBe(1);
    const flag = tempSpec((s) => (s['x-proofage'].statuses[0].final = 'yes'));
    expect(generator(['--spec', flag.spec, '--out', flag.out]).status).toBe(1);
  });

  it('keeps a hostile string inert in the generated file', () => {
    const t = tempSpec((s) => (s['x-proofage'].reasons[0].code = "a'b\\c\n"));
    const result = generator(['--spec', t.spec, '--out', t.out]);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(t.out, 'utf8')).toContain("'a\\'b\\\\c\\n'");
  });

  it('offers every published reason with its outcome and scope', () => {
    expect(REASON_CODES).toEqual(facts.reasons.map((r) => r.code));
    for (const r of facts.reasons) {
      expect(reasonInfo(r.code)).toEqual({ code: r.code, outcome: r.outcome, scope: r.scope });
    }
  });

  it.each(['future.check.not_invented_yet', 'document.quality.poor', '', null, undefined, 'constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    'reads %s as an unknown reason, not a throw',
    (code) => expect(reasonInfo(code)).toBeNull(),
  );

  it('isFinal follows the final flag of every published status', () => {
    for (const s of facts.statuses) {
      expect(isFinal(s.value)).toBe(s.final);
    }
    for (const unknown of ['held_for_something_new', 'constructor', 'toString', '__proto__', '', null, undefined]) {
      expect(isFinal(unknown)).toBe(false);
    }
  });

  it('isApproved and needsResubmission name one status each', () => {
    for (const s of facts.statuses) {
      expect(isApproved(s.value)).toBe(s.value === 'approved');
      expect(needsResubmission(s.value)).toBe(s.value === 'resubmission_requested');
    }
    for (const unknown of ['something_new', 'constructor', '', null, undefined]) {
      expect(isApproved(unknown)).toBe(false);
      expect(needsResubmission(unknown)).toBe(false);
    }
  });

  it('offers every status, the filterable ones to the list filter and the subscribable ones to a subscription', () => {
    expect([...VERIFICATION_STATUSES]).toEqual(facts.statuses.map((s) => s.value));
    expect([...LIST_VERIFICATIONS_STATUSES]).toEqual(facts.statuses.filter((s) => s.filterable).map((s) => s.value));
    expect([...WEBHOOK_SUBSCRIPTION_STATUSES]).toEqual(facts.statuses.filter((s) => s.subscribable).map((s) => s.value));
  });

  it('a status or reason added later still type-checks', () => {
    const params: ListVerificationsParams = { status: ['approved', 'held_for_something_new'] };
    const body: CreateWebhookSubscriptionPayload = { url: 'https://example.com/hook', statuses: ['approved', 'something_new'] };
    expectTypeOf<Verification['reason']>().toEqualTypeOf<Reason | null>();
    expectTypeOf<WebhookPayload['reason']>().toEqualTypeOf<Reason | null>();
    void params;
    void body;
  });
});
