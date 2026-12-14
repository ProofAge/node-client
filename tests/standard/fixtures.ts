import { readFileSync } from 'node:fs';

const DIR = new URL('../sdk-standard/', import.meta.url);

export interface Manifest {
  standard: string;
  files: Record<string, { sha256: string; kinds?: string[] }>;
}

export interface FixtureCase {
  kind: string;
  name: string;
  [key: string]: unknown;
}

export interface FixtureFile {
  version: number;
  cases?: FixtureCase[];
  [key: string]: unknown;
}

export function loadManifest(): Manifest {
  return JSON.parse(readFileSync(new URL('manifest.json', DIR), 'utf8')) as Manifest;
}

export function loadFixture(path: string): FixtureFile {
  return JSON.parse(readFileSync(new URL(path, DIR), 'utf8')) as FixtureFile;
}

/** The fixture files, as the manifest lists them (those that carry kinds). */
export function fixturePaths(): string[] {
  return Object.entries(loadManifest().files)
    .filter(([, entry]) => entry.kinds !== undefined)
    .map(([path]) => path);
}

/** `cases` of a file; for hmac-vectors.json its four arrays, in the order the standard names them. */
export function casesOf(file: FixtureFile): FixtureCase[] {
  if (Array.isArray(file.cases)) {
    return file.cases;
  }
  const all: FixtureCase[] = [];
  for (const key of ['json', 'multipart', 'timestamped', 'webhook']) {
    const part = file[key];
    if (Array.isArray(part)) {
      all.push(...(part as FixtureCase[]));
    }
  }
  return all;
}
