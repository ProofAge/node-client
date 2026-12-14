/*
 * Shared by scripts/sync-standard.mjs and scripts/check-drift.mjs: where the ProofAge SDK
 * standard lives, how to read it, and how to check a copy of it.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STANDARD_VERSION = '1';
export const STANDARD_REPO = 'https://github.com/ProofAge/sdk-standard';
export const STANDARD_RAW = 'https://raw.githubusercontent.com/ProofAge/sdk-standard';
export const SPEC_URL = 'https://docs.proofage.net/openapi.json';
export const STANDARD_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../tests/sdk-standard');

/** Directories that are vendored next to manifest.json, with the shape of a file name in each. */
const VENDORED = /^(fixtures|shared|schemas)\/[a-z0-9][a-z0-9.-]*\.(json|md)$/;

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Reads `relativePath` under `base`, which is an http(s) URL or a local directory. */
export async function readSource(base, relativePath) {
  if (/^https?:\/\//.test(base)) {
    const url = `${base.replace(/\/$/, '')}/${relativePath}`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Could not fetch ${url}: HTTP ${response.status}`);
    }
    return Buffer.from(await response.arrayBuffer());
  }
  return readFileSync(join(base, relativePath));
}

/** Highest `v<integer>` among the tags of a `git ls-remote --tags` listing, compared as a number. */
export function latestStandardTag(lsRemoteOutput) {
  let best = null;
  for (const line of lsRemoteOutput.split('\n')) {
    const match = /\trefs\/tags\/v(\d+)$/.exec(line.trimEnd());
    if (match && (best === null || Number(match[1]) > best)) {
      best = Number(match[1]);
    }
  }
  return best === null ? null : `v${best}`;
}

/**
 * Checks `value` against the subset of JSON Schema that schemas/manifest.schema.json uses:
 * type, required, properties, additionalProperties (boolean or schema), items, pattern, minLength.
 * Returns a list of problems; empty means valid.
 */
export function validateSchema(schema, value, at = '$') {
  const problems = [];
  const type = schema.type;
  const actual = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  if (type !== undefined && actual !== type) {
    return [`${at}: expected ${type}, got ${actual}`];
  }
  if (type === 'string') {
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
      problems.push(`${at}: does not match ${schema.pattern}`);
    }
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      problems.push(`${at}: shorter than ${schema.minLength}`);
    }
  }
  if (type === 'array' && schema.items !== undefined) {
    value.forEach((item, i) => problems.push(...validateSchema(schema.items, item, `${at}[${i}]`)));
  }
  if (type === 'object') {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) {
        problems.push(`${at}: missing ${key}`);
      }
    }
    const known = schema.properties ?? {};
    for (const [key, child] of Object.entries(value)) {
      if (Object.hasOwn(known, key)) {
        problems.push(...validateSchema(known[key], child, `${at}.${key}`));
      } else if (schema.additionalProperties === false) {
        problems.push(`${at}: unexpected ${key}`);
      } else if (typeof schema.additionalProperties === 'object') {
        problems.push(...validateSchema(schema.additionalProperties, child, `${at}.${key}`));
      }
    }
  }
  return problems;
}

/**
 * Vendors the standard: reads and checks everything first, writes nothing unless all of it is
 * good, then writes the bytes as read and removes vendored files the manifest does not list.
 */
export async function syncStandard({ src, dest }) {
  const manifestBytes = await readSource(src, 'manifest.json');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.standard !== STANDARD_VERSION) {
    throw new Error(`this SDK targets standard v${STANDARD_VERSION}, the source is v${manifest.standard}`);
  }
  const paths = Object.keys(manifest.files ?? {});
  for (const path of paths) {
    if (!VENDORED.test(path)) {
      throw new Error(`refusing manifest path "${path}"`);
    }
  }
  const files = new Map();
  for (const path of paths) {
    const bytes = await readSource(src, path);
    if (sha256(bytes) !== manifest.files[path].sha256) {
      throw new Error(`${path} does not match the sha256 in manifest.json`);
    }
    files.set(path, bytes);
  }
  const schemaBytes = files.get('schemas/manifest.schema.json');
  if (schemaBytes !== undefined) {
    const problems = validateSchema(JSON.parse(schemaBytes.toString('utf8')), manifest);
    if (problems.length > 0) {
      throw new Error(`manifest.json is not valid against schemas/manifest.schema.json: ${problems.join('; ')}`);
    }
  }

  mkdirSync(dest, { recursive: true });
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(dest, path)), { recursive: true });
    writeFileSync(join(dest, path), bytes);
  }
  writeFileSync(join(dest, 'manifest.json'), manifestBytes);
  for (const dir of ['fixtures', 'shared', 'schemas']) {
    let present = [];
    try {
      present = readdirSync(join(dest, dir));
    } catch {
      continue;
    }
    for (const name of present) {
      if (!files.has(`${dir}/${name}`)) {
        rmSync(join(dest, dir, name), { recursive: true, force: true });
      }
    }
  }
  return { files: files.size, standard: manifest.standard };
}
