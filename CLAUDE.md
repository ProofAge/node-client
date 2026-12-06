# Working in this repo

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

## HMAC vectors

`tests/fixtures/hmac-vectors.json` is a verbatim copy of `resources/hmac-vectors.json` from
`proofage/php-sdk` — the file the app also runs through its real `VerifyHmacSignature`
middleware. Refresh it by copying when that file changes; never edit it by hand. A signing
change here that breaks a vector breaks real requests.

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
