#!/usr/bin/env node
/*
 * Weekly drift check: compares the bundled openapi.json and the vendored standard manifest with
 * the live ones. Built-ins only, so CI needs no `npm ci`.
 *
 *   PROOFAGE_OPENAPI_SRC    a URL or local file instead of the published spec
 *   PROOFAGE_STANDARD_SRC   a local directory instead of the latest released tag of sdk-standard
 *
 * Exit 0 when nothing differs, 1 on a difference, 2 when the live side cannot be read.
 * The live reference for the standard is its highest `v<N>` tag, never `main`. While no tag
 * exists there is nothing to compare, and the check is skipped with a message.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { latestStandardTag, readSource, SPEC_URL, STANDARD_DIR, STANDARD_RAW, STANDARD_REPO, STANDARD_VERSION } from './lib/standard.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let failed = false;

function differs(message) {
  console.error(message);
  failed = true;
}

try {
  const live = await readSource(...splitSource(process.env.PROOFAGE_OPENAPI_SRC ?? SPEC_URL));
  if (Buffer.compare(live, readFileSync(resolve(root, 'openapi.json'))) === 0) {
    console.log('ok   openapi.json matches the published spec');
  } else {
    differs('openapi.json is behind the published spec: run npm run sync-spec');
  }

  let liveManifest;
  let origin;
  if (process.env.PROOFAGE_STANDARD_SRC) {
    origin = process.env.PROOFAGE_STANDARD_SRC;
    liveManifest = await readSource(origin, 'manifest.json');
  } else {
    let tags = '';
    try {
      tags = execFileSync('git', ['ls-remote', '--tags', '--refs', `${STANDARD_REPO}.git`, 'v*'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      // A repository that is not public yet answers "not found": no release exists to compare with.
      if (!/not found/i.test(String(error.stderr))) {
        throw error;
      }
    }
    const tag = latestStandardTag(tags);
    if (tag === null) {
      console.log('skip no released standard tag yet: nothing to compare the vendored standard with');
    } else {
      origin = `${STANDARD_RAW}/${tag}`;
      liveManifest = await readSource(origin, 'manifest.json');
    }
  }

  if (liveManifest !== undefined) {
    const liveVersion = JSON.parse(liveManifest.toString('utf8')).standard;
    const vendored = readFileSync(resolve(STANDARD_DIR, 'manifest.json'));
    if (Number(liveVersion) > Number(STANDARD_VERSION)) {
      differs(`ProofAge SDK standard v${liveVersion} is out; this SDK implements v${STANDARD_VERSION}`);
    } else if (Buffer.compare(liveManifest, vendored) !== 0) {
      differs(`tests/sdk-standard differs from sdk-standard v${STANDARD_VERSION}: run npm run sync-spec`);
    } else {
      console.log(`ok   tests/sdk-standard matches sdk-standard v${STANDARD_VERSION} (${origin})`);
    }
  }
} catch (error) {
  console.error(`check-drift: could not read the live side: ${error.message}`);
  process.exit(2);
}

process.exit(failed ? 1 : 0);

/** A URL or a local file as the (base, path) pair readSource takes. */
function splitSource(src) {
  if (/^https?:\/\//.test(src)) {
    const at = src.lastIndexOf('/');
    return [src.slice(0, at), src.slice(at + 1)];
  }
  return [dirname(resolve(src)), resolve(src).split('/').pop()];
}
