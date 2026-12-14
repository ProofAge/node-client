# Working in this repo

Implements ProofAge SDK standard v1 (https://github.com/ProofAge/sdk-standard/tree/v1).

## Releasing

**Take the next version from the registry, never from `git tag` or `package.json`.**
Run `npm run check-release <version>` first — it prints what npm serves and refuses a number
that is already taken or below the published latest.

This is not a formality. In the sibling `proofage/laravel-client` the git tags are missing
several published releases, and picking the next version from `git tag` there produced a tag on
a number Packagist already served from different code. The habit is what keeps both repos safe.

Release steps: `npm version <patch|minor> --no-git-tag-version` → commit `chore: release X.Y.Z`
→ push `main` → `git tag vX.Y.Z` → push the tag. The tag triggers Trusted Publishing; never run
`npm publish` by hand.

`npm version` also regenerates `src/version.ts` (the `version` lifecycle script runs
`scripts/sync-version.mjs`), which is what the client sends in `X-ProofAge-Sdk` and
`User-Agent`. Never edit that file by hand; `tests/sdk-identification.test.ts` fails if it
drifts from `package.json`.

## Changing the API surface

The API change checklist for every client lives in `.ai/guidelines/api-changes.md` in the app repo (`ProofAge/web-app`). In short — `npm run sync-spec`
(reads `https://docs.proofage.net/openapi.json`; set `PROOFAGE_OPENAPI_SRC` to the docs checkout's
`openapi.json` to take a spec that is not published yet), then make
`tests/api-contract.test.ts` pass by updating `OPERATIONS`, `src/types.ts` and `AGENTS.md`
together. `AGENTS.md` ships to consumers and is the authoritative response contract; this file
does not ship (see `files` in package.json), so maintainer notes belong here.

## Standard

The behaviour shared by every ProofAge SDK is `ProofAge/sdk-standard`, vendored under `tests/sdk-standard/`
(`manifest.json`, `fixtures/`, `schemas/`, `shared/`, paths unchanged). `npm run sync-spec` refreshes the
bundled spec, the standard and `src/facts.generated.ts`; set `PROOFAGE_OPENAPI_SRC` and
`PROOFAGE_STANDARD_SRC` to local files for sources that are not published yet. Never edit the vendored copy
by hand: a fixture that looks wrong is fixed in the standard's repository and synced again.

- `src/facts.generated.ts` is generated from the `x-proofage` block of `openapi.json`; never edit it, run `npm run generate`.
- `tests/standard-fixtures.test.ts` runs every case through the one dispatch table in `tests/standard/registry.ts`. A new fixture kind needs a runner in `tests/standard/`; a kind with none fails.
- The HMAC vectors are `tests/sdk-standard/fixtures/hmac-vectors.json`, shared with the app's `VerifyHmacSignature` test. A signing change that breaks a vector breaks real requests.
- The weekly `drift` workflow (`npm run check-drift`) compares the bundled spec and the vendored manifest with the live ones.

## Runtimes

The package runs with no flags on Node 22+, Deno 2 (Supabase Edge Functions), Bun, Cloudflare
Workers (without `nodejs_compat`) and Vercel's Edge runtime (Edge routes and Next.js
middleware). The main entry therefore imports nothing from `node:` and never touches `Buffer`:
SHA-256/HMAC come from `@noble/hashes` (bundled into dist by tsup, see `src/crypto.ts`), UUIDs
and fetch from the web globals. The one Node built-in use, `downloadMediaTo()`, loads `node:fs`
through a variable specifier so bundlers leave it alone. Keep signing synchronous: an async
`verifyWebhookSignature()` that a caller forgets to await would accept every webhook.

`runtimes/run.sh <node|deno|bun|cloudflare|next ...>` packs the package and runs one scenario
(`runtimes/shared/scenario.mjs`: HMAC vectors, create, list, get, workspace, multipart upload,
download, env keys, wrong-secret refusal, webhooks) on each target against
`runtimes/stand-in.mjs`, which re-checks every signature with node:crypto, not the SDK. CI runs
every target. Without a local Deno or Bun, put shims on PATH that run the official images:
`docker run --rm --network host -v "$PWD":"$PWD" -w "$PWD" denoland/deno:2.1.4 deno "$@"` (and
`oven/bun`).

The same targets run against the real API with a test workspace's keys (`?live=1` on the
Worker and the Next.js routes, `main.mjs live` for the CLI): that is how a deploy to Workers,
Vercel or Supabase is checked by hand.
