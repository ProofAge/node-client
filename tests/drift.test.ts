import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;
const spec = join(root, 'openapi.json');
const standard = join(root, 'tests/sdk-standard');

function drift(env: Record<string, string>) {
  return spawnSync(process.execPath, [join(root, 'scripts/check-drift.mjs')], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'proofage-drift-'));
}

describe('check-drift', () => {
  it('passes against the bundled spec and the vendored manifest', () => {
    const result = drift({ PROOFAGE_OPENAPI_SRC: spec, PROOFAGE_STANDARD_SRC: standard });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.match(/^ok/gm)).toHaveLength(2);
  });

  it('fails when the published spec differs', () => {
    const copy = join(tempDir(), 'openapi.json');
    writeFileSync(copy, readFileSync(spec, 'utf8') + ' ');
    const result = drift({ PROOFAGE_OPENAPI_SRC: copy, PROOFAGE_STANDARD_SRC: standard });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('run npm run sync-spec');
  });

  it('fails when the standard has changed under the same version', () => {
    const dir = tempDir();
    cpSync(standard, dir, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    manifest.files['fixtures/retry.json'].sha256 = '0'.repeat(64);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    const result = drift({ PROOFAGE_OPENAPI_SRC: spec, PROOFAGE_STANDARD_SRC: dir });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('differs from sdk-standard v1');
  });

  it('fails when a newer standard is out', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ standard: '2', files: {} }));
    const result = drift({ PROOFAGE_OPENAPI_SRC: spec, PROOFAGE_STANDARD_SRC: dir });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('v2 is out');
  });

  it('picks the highest released tag, numerically', async () => {
    const { latestStandardTag } = await import(new URL('../scripts/lib/standard.mjs', import.meta.url).href);
    expect(latestStandardTag('a\trefs/tags/v1\nb\trefs/tags/v2\nc\trefs/tags/v10\nd\trefs/tags/v2-draft\ne\trefs/tags/v1.1\n')).toBe('v10');
    expect(latestStandardTag('a\trefs/tags/v9\nb\trefs/tags/v10\n')).toBe('v10');
    expect(latestStandardTag('')).toBeNull();
    expect(latestStandardTag('a\trefs/tags/v2-draft\n')).toBeNull();
  });

  it('the workflow runs weekly, can be started by hand, and runs the drift script', () => {
    const yml = readFileSync(join(root, '.github/workflows/drift.yml'), 'utf8');
    for (const text of ['schedule:', 'cron:', 'workflow_dispatch', 'node scripts/check-drift.mjs']) {
      expect(yml).toContain(text);
    }
  });
});
