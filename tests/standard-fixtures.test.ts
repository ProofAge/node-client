import { afterEach, describe, expect, it, vi } from 'vitest';
import { casesOf, fixturePaths, loadFixture, loadManifest } from './standard/fixtures.js';
import { PENDING_KINDS, RUNNERS, runCase, SKIPPED_KINDS } from './standard/registry.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const manifest = loadManifest();
const manifestKinds = [...new Set(Object.values(manifest.files).flatMap((entry) => entry.kinds ?? []))];

for (const path of fixturePaths()) {
  const file = loadFixture(path);
  const listed = manifest.files[path]!.kinds!;

  describe(path, () => {
    for (const c of casesOf(file)) {
      (PENDING_KINDS.has(c.kind) ? it.todo : it)(`${c.kind}: ${c.name}`, () => runCase(c, file));
    }

    it('every case carries a kind this file lists in the manifest', () => {
      for (const c of casesOf(file)) {
        expect(listed, `${c.name}`).toContain(c.kind);
      }
    });

    // hmac-vectors.json repeats a name between its `json` and `timestamped` arrays (the same
    // request, signed with and without a timestamp), so a name is unique per kind in a file.
    it('every case has a name, unique among the cases of its kind in its file', () => {
      const names = casesOf(file).map((c) => `${c.kind}/${c.name}`);
      expect(casesOf(file).every((c) => typeof c.name === 'string' && c.name !== '')).toBe(true);
      expect(new Set(names).size).toBe(names.length);
    });
  });
}

describe('dispatch', () => {
  it('has a handler for exactly the kinds of the manifest, minus the named skips', () => {
    const expected = manifestKinds.filter((k) => !SKIPPED_KINDS.has(k) && !PENDING_KINDS.has(k));
    expect(Object.keys(RUNNERS).sort()).toEqual(expected.sort());
  });

  it('every named skip is a kind of the manifest', () => {
    for (const kind of SKIPPED_KINDS) {
      expect(manifestKinds).toContain(kind);
    }
  });

  it('fails on a kind it does not know', () => {
    expect(() => runCase({ kind: 'x.unknown-kind', name: 'unknown kind' }, {})).toThrow(
      'No runner for fixture kind "x.unknown-kind"',
    );
  });

  it('fails on a kind that is a property of every object', () => {
    for (const kind of ['constructor', 'toString', '__proto__']) {
      expect(() => runCase({ kind, name: 'x' }, {})).toThrow('No runner');
    }
  });
});
