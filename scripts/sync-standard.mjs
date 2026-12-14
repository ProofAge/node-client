#!/usr/bin/env node
/*
 * Vendors the ProofAge SDK standard into tests/sdk-standard: manifest.json, fixtures/, schemas/
 * and shared/, with their paths unchanged. Source defaults to the v1 tag of ProofAge/sdk-standard.
 * PROOFAGE_STANDARD_SRC overrides it with a local directory (or another URL base), for example
 * a checkout of the standard before the tag exists.
 */
import { STANDARD_DIR, STANDARD_RAW, STANDARD_VERSION, syncStandard } from './lib/standard.mjs';

const src = process.env.PROOFAGE_STANDARD_SRC ?? `${STANDARD_RAW}/v${STANDARD_VERSION}`;
const dest = process.env.PROOFAGE_STANDARD_DEST ?? STANDARD_DIR;

try {
  const { files, standard } = await syncStandard({ src, dest });
  console.log(`Synced standard v${standard}: ${src} -> ${dest.endsWith('tests/sdk-standard') ? 'tests/sdk-standard' : dest} (${files} files)`);
} catch (error) {
  console.error(`sync-standard: ${error.message}`);
  process.exit(1);
}
