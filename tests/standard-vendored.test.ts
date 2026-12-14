import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;
const vendored = join(root, 'tests/sdk-standard');
const manifest = JSON.parse(readFileSync(join(vendored, 'manifest.json'), 'utf8')) as {
  standard: string;
  files: Record<string, { sha256: string; kinds?: string[] }>;
};

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'proofage-standard-'));
}

function sync(src: string, dest: string) {
  return spawnSync(process.execPath, [join(root, 'scripts/sync-standard.mjs')], {
    env: { ...process.env, PROOFAGE_STANDARD_SRC: src, PROOFAGE_STANDARD_DEST: dest },
    encoding: 'utf8',
  });
}

function copyOfVendored(): string {
  const dir = tempDir();
  cpSync(vendored, dir, { recursive: true });
  return dir;
}

describe('the vendored standard', () => {
  it('every vendored file has the sha256 the manifest states', () => {
    for (const [path, entry] of Object.entries(manifest.files)) {
      expect(sha256(join(vendored, path)), path).toBe(entry.sha256);
    }
  });

  it('nothing is vendored that the manifest does not list', () => {
    const present: string[] = [];
    for (const dir of ['fixtures', 'shared', 'schemas']) {
      for (const name of readdirSync(join(vendored, dir))) {
        present.push(`${dir}/${name}`);
      }
    }
    expect(present.sort()).toEqual(Object.keys(manifest.files).sort());
  });

  it('the manifest is for the standard version this SDK targets', () => {
    expect(manifest.standard).toBe('1');
  });

  it('manifest.json is valid against the vendored schemas/manifest.schema.json', async () => {
    const { validateSchema } = await import(new URL('../scripts/lib/standard.mjs', import.meta.url).href);
    const schema = JSON.parse(readFileSync(join(vendored, 'schemas/manifest.schema.json'), 'utf8'));
    expect(validateSchema(schema, manifest)).toEqual([]);
    expect(validateSchema(schema, { standard: 1, files: {} })).not.toEqual([]);
    expect(validateSchema(schema, { standard: '1', files: { 'a.json': { sha256: 'x' } } })).not.toEqual([]);
  });

  it('sync-standard copies a good source byte for byte', () => {
    const src = copyOfVendored();
    const dest = tempDir();
    const result = sync(src, dest);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^Synced standard v1: .* \(15 files\)/);
    for (const path of Object.keys(manifest.files)) {
      expect(sha256(join(dest, path)), path).toBe(manifest.files[path]!.sha256);
    }
    expect(sha256(join(dest, 'manifest.json'))).toBe(sha256(join(vendored, 'manifest.json')));
  });

  it('sync-standard writes nothing when a file does not match its hash', () => {
    const src = copyOfVendored();
    const file = join(src, 'fixtures/retry.json');
    writeFileSync(file, readFileSync(file, 'utf8') + ' ');
    const dest = tempDir();
    const result = sync(src, dest);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('fixtures/retry.json');
    expect(readdirSync(dest)).toEqual([]);
  });

  it('sync-standard refuses a manifest path that leaves the directory', () => {
    const src = copyOfVendored();
    const bad = { ...manifest, files: { ...manifest.files, '../evil.json': { sha256: '0'.repeat(64) } } };
    writeFileSync(join(src, 'manifest.json'), JSON.stringify(bad));
    const dest = tempDir();
    const result = sync(src, dest);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('../evil.json');
    expect(readdirSync(dest)).toEqual([]);
  });

  it('sync-standard refuses another version of the standard', () => {
    const src = copyOfVendored();
    writeFileSync(join(src, 'manifest.json'), JSON.stringify({ ...manifest, standard: '2' }));
    const dest = tempDir();
    const result = sync(src, dest);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('v2');
    expect(readdirSync(dest)).toEqual([]);
  });

  it('sync-standard refuses a manifest that does not match its own schema', () => {
    const src = copyOfVendored();
    const bad = { ...manifest, extra: true };
    writeFileSync(join(src, 'manifest.json'), JSON.stringify(bad));
    const dest = tempDir();
    const result = sync(src, dest);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('manifest.schema.json');
    expect(readdirSync(dest)).toEqual([]);
  });

  it('sync-standard removes a vendored file the manifest no longer lists', () => {
    const src = copyOfVendored();
    const dest = copyOfVendored();
    mkdirSync(join(dest, 'fixtures'), { recursive: true });
    writeFileSync(join(dest, 'fixtures/old-kind.json'), '{}');
    const result = sync(src, dest);
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(dest, 'fixtures/old-kind.json'))).toBe(false);
  });
});

describe('the documents', () => {
  const read = (path: string) => readFileSync(join(root, path), 'utf8');
  const agents = read('AGENTS.md');

  it('AGENTS.md carries each shared paragraph verbatim', () => {
    for (const path of Object.keys(manifest.files).filter((p) => p.startsWith('shared/'))) {
      expect(agents.includes(readFileSync(join(vendored, path), 'utf8').replace(/\n$/, '')), path).toBe(true);
    }
  });

  it.each(['README.md', 'AGENTS.md', 'CLAUDE.md'])('%s declares the vendored standard version', (file) => {
    expect(read(file)).toContain(`Implements ProofAge SDK standard v${manifest.standard}`);
    expect(read(file)).toContain(`https://github.com/ProofAge/sdk-standard/tree/v${manifest.standard}`);
  });

  it('AGENTS.md names every error class and every new helper', () => {
    for (const name of [
      'BadRequestError', 'AuthenticationError', 'PaymentRequiredError', 'PermissionError', 'NotFoundError', 'ConflictError',
      'ValidationError', 'RateLimitError', 'ServerError', 'NetworkError', 'WebhookVerificationError', 'retryAfterCap',
      'reasonInfo', 'isFinal', 'isApproved', 'needsResubmission', 'listAll', 'verifyWebhook', 'buildSignedWebhook', 'deliveryId',
    ]) {
      expect(agents, name).toContain(name);
    }
  });

  it('no document mentions the webhook method key', () => {
    for (const file of ['README.md', 'AGENTS.md', 'CHANGELOG.md']) {
      expect(read(file), file).not.toContain('"method"');
    }
  });
});
