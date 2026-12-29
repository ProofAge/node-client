# ProofAge Node.js Client — Age Verification for Node.js

**Platform:** https://proofage.net | **npm:** https://www.npmjs.com/package/@proofage/node

A Node.js client for the [ProofAge](https://proofage.net) API with **HMAC request signing** and **webhook signature verification**.

Implements ProofAge SDK standard v2 ([sdk-standard](https://github.com/ProofAge/sdk-standard/tree/v2)).

## About ProofAge

ProofAge is an online age verification platform enabling websites to confirm users meet minimum age requirements through a hosted, privacy-focused KYC process — without server-side document handling. It supports alcohol/tobacco/cannabis commerce, adult content platforms, gambling sites, and age-restricted subscriptions.

This package provides a first-class Node.js integration: auto-configuration from environment variables, HMAC-signed API calls, a drop-in webhook handler for Next.js App Router, Hono, Cloudflare Workers, and any framework with a standard `Request`, plus a CLI verification command.

## Requirements

The same package runs, with no flags or polyfills, on:

| Runtime | Supported | Tested in CI |
| --- | --- | --- |
| Node.js (servers, AWS Lambda, Vercel Functions, Netlify Functions) | 22.0+, 24, 26 | 22.0.0, 22, 24, 26 |
| Deno, including Supabase Edge Functions | 2.x | 2.1.4 (Supabase's) and the latest 2.x |
| Bun | 1.1+ | 1.1.0 and the latest |
| Cloudflare Workers | with or without `nodejs_compat` | both, in workerd via Wrangler |
| Vercel Edge runtime: Edge routes and Next.js middleware | ✓ | Next.js 15.5 and 16 (`next build` + `next start`) |

The published types compile without `@types/node` (TypeScript 5 and 7, strict, no
`skipLibCheck`), and the package resolves correctly from ESM and CommonJS under every
`moduleResolution`.

A Node.js line stays supported for 12 months after it reaches end-of-life upstream; the
minimum is raised only in a minor release, announced one release ahead.

| Node.js | End-of-life upstream | Supported until |
| --- | --- | --- |
| 22 | 2027-04-30 | 2028-04-30 |
| 24 | 2028-04-30 | 2029-04-30 |
| 26 | 2029-04-30 | 2030-04-30 |

It needs no Node built-ins and no `Buffer`: signing uses a bundled SHA-256/HMAC (from
[@noble/hashes](https://github.com/paulmillr/noble-hashes), MIT, notice in `LICENSE`), and
requests use the platform's `fetch`. The one exception is `downloadMediaTo()`, which writes a
file: use it on Node, Deno or Bun. Where there is no file system, such as Vercel's Edge runtime,
it throws a `ProofAgeError` (a Worker writes only to its temporary in-memory `/tmp`); use
`downloadMedia()`, which returns a web stream.

## Installation

```bash
npm install @proofage/node    # or: pnpm add / yarn add / bun add @proofage/node
```

On Deno and in Supabase Edge Functions, import it with the `npm:` specifier; there is nothing to install:

```ts
import { ProofAgeClient } from 'npm:@proofage/node';

const client = new ProofAgeClient({
  apiKey: Deno.env.get('PROOFAGE_API_KEY'),
  secretKey: Deno.env.get('PROOFAGE_SECRET_KEY'),
});
```

A Supabase Edge Function that receives ProofAge's webhooks must be deployed with JWT
verification off (`supabase functions deploy <name> --no-verify-jwt`, or `verify_jwt = false`
for that function in `supabase/config.toml`). ProofAge signs its webhooks with HMAC and sends no
Supabase JWT, so with the default setting Supabase answers `401 UNAUTHORIZED_NO_AUTH_HEADER`
before your code runs, and a `4xx` is not retried.

On Cloudflare Workers there is no `process.env` (unless you turn on `nodejs_compat`), so pass the
keys from the Worker's environment:

```ts
import { ProofAgeClient, webhookHandler } from '@proofage/node';

export default {
  async fetch(request: Request, env: { PROOFAGE_API_KEY: string; PROOFAGE_SECRET_KEY: string }) {
    const keys = { apiKey: env.PROOFAGE_API_KEY, secretKey: env.PROOFAGE_SECRET_KEY };
    if (new URL(request.url).pathname === '/webhooks/proofage') {
      return webhookHandler(async (payload) => { /* update your records */ }, keys)(request);
    }
    const client = new ProofAgeClient(keys);
    const { url } = (await client.verifications().create({ external_id: 'user_123' }))!;
    return Response.redirect(url, 303);
  },
};
```

## Quick Start

Set your environment variables:

```bash
PROOFAGE_API_KEY=pk_live_...
PROOFAGE_SECRET_KEY=sk_live_...
# Optional:
# PROOFAGE_BASE_URL=https://api.proofage.net
# PROOFAGE_WEBHOOK_TOLERANCE=300
```

Create a client — keys resolve from env automatically:

```typescript
import { ProofAgeClient } from '@proofage/node';

const client = new ProofAgeClient();

const workspace = await client.workspace().get();

const verification = await client.verifications().create({
  callback_url: 'https://your-app.com/verify/complete',  // optional
  metadata: { order_id: '123' },
});
```

Or pass config explicitly:

```typescript
const client = new ProofAgeClient({
  apiKey: 'pk_live_...',
  secretKey: 'sk_live_...',
});
```

## Configuration

All options fall back to environment variables, then to defaults.

| Option | Env var | Default | Description |
|--------|---------|---------|-------------|
| `apiKey` | `PROOFAGE_API_KEY` | — | Workspace API key |
| `secretKey` | `PROOFAGE_SECRET_KEY` | — | Secret key for HMAC signing |
| `baseUrl` | `PROOFAGE_BASE_URL` | `https://api.proofage.net` | API **origin, without `/v1`** — the client appends the version. A trailing `/v1` is stripped. |
| `version` | `PROOFAGE_VERSION` | `v1` | API version path segment |
| `timeout` | `PROOFAGE_TIMEOUT` | `30000` | Request timeout (ms) |
| `retryAttempts` | `PROOFAGE_RETRY_ATTEMPTS` | `3` | Total attempts for transient failures (see below) |
| `retryDelay` | `PROOFAGE_RETRY_DELAY` | `1000` | Base delay between retries (ms), multiplied by the attempt number |
| `retryAfterCap` | `PROOFAGE_RETRY_AFTER_CAP` | `60` | The longest `Retry-After` (seconds) a call waits out before retrying a 429; a longer one throws `RateLimitError` at once with the wait in `retryAfter` |
| `sdkTokens` | — | `[]` | For wrapper packages: `<name>/<version>` tokens prepended to `X-ProofAge-Sdk` (see below) |
| `userAgent` | — | `ProofAge-Node/<version> (<runtime> <version>)`, e.g. `(Node 24.11.0)`, `(Deno 2.1.4)`, `(Cloudflare-Workers)` | Overrides the `User-Agent` header |
| `clock` | — | `Date.now` | Milliseconds since the epoch, read on every attempt for `X-Timestamp`; set it in tests |

The default moved from `https://api.proofage.xyz` to `https://api.proofage.net` in 0.14.0. The old host still answers identically (same keys, same signatures), so a `baseUrl` pinned to it keeps working.

**Retries.** GET requests retry on 408, 429, 5xx, timeouts and network errors. The two create calls
(`verifications().create()` and `webhookSubscriptions().create()`) send an `Idempotency-Key`, so they retry
the same way, and also on `409 IDEMPOTENCY_KEY_IN_PROGRESS` after its `Retry-After`; every attempt sends the same
key. Other POST and DELETE requests (consent, upload, submit, block, erase, test outcome, subscription delete) retry
**only** on 429 and on network errors raised before the request was sent (DNS failure, connection refused) — never
on a 5xx or a timeout, where the server may already have acted. A 429 is retried on every method: it waits for the API's `Retry-After` (up to `retryAfterCap`), or backs off when there is none; `REAUTH_RATE_LIMITED` is thrown at once. Media
downloads never retry an HTTP status.

Before it re-attempts a non-GET request the client waits for a later whole second, so the new signature differs
from the previous one. If the host's clock is more than 300 s off, the API answers `401 TIMESTAMP_OUT_OF_RANGE`;
the client reads the `Date` header of that answer, remembers the offset for the life of the instance, and resends
the request once with the corrected time (not counted in `retryAttempts`). Fix the host clock all the same.

A non-GET request answered `401 REPLAYED_REQUEST` (two identical requests signed in the same second share a
signature, and the API refuses the second before processing it) is signed again in the next second and sent once
more, whatever `retryAttempts` is; this resend is not counted in it. A second `REPLAYED_REQUEST` throws.

**Timestamps and idempotency.** Every request carries `X-Timestamp` (Unix seconds), which is part of the signed
string. The API accepts a timestamped request once, so each attempt, retries included, is stamped and signed
again; keep the host clock accurate (the window is 300 s, `TIMESTAMP_OUT_OF_RANGE` otherwise). A create call
generates a UUID v4 `Idempotency-Key` per call; pass your own to make a call you repeat yourself create at most
one resource:

```typescript
await client.verifications().create({ external_id: 'order-42' }, { idempotencyKey: 'order-42-attempt' });
```

**SDK identification.** Every request carries `X-ProofAge-Sdk: node/<package version>` and
`User-Agent: ProofAge-Node/<package version> (<runtime> <runtime version>)` (`Node`, `Deno`, `Supabase-Edge`, `Bun`, `Cloudflare-Workers` or `Vercel-Edge`), so ProofAge support can
tell which client and version sent it. Neither header is part of the HMAC signature. A package
that wraps this client names itself with `sdkTokens`, outermost first; the client's own token
always stays last:

```typescript
const client = new ProofAgeClient({ sdkTokens: ['shopify-app/1.4.0'] });
// X-ProofAge-Sdk: shopify-app/1.4.0 node/0.6.0
```

## API Methods

- `client.workspace().get()` — `GET /v1/workspace`
- `client.workspace().getConsent()` — `GET /v1/consent`
- `client.verifications().create(body)` — `POST /v1/verifications`
- `client.verifications().list(params)` — `GET /v1/verifications` (filters and cursor paging; resolves to `{ data, next_cursor }`)
- `client.verifications(id).get()` / `client.verifications().find(id)` — `GET /v1/verifications/{id}`
- `client.verifications(id).acceptConsent(body)` — `POST /v1/verifications/{id}/consent`
- `client.verifications(id).uploadMedia(payload)` — `POST /v1/verifications/{id}/media` (multipart; resolves to `null`)
- `client.verifications(id).submit()` — `POST /v1/verifications/{id}/submit` (resolves to `null`)
- `client.verifications(id).document()` — `GET /v1/verifications/{id}/document`
- `client.verifications(id).downloadMedia(mediaId)` — `GET /v1/verifications/{id}/media/{mediaId}` (a web `ReadableStream`)
- `client.verifications(id).downloadMediaTo(mediaId, path)` — same, streamed to a file; resolves to the path
- `client.verifications(id).estimation()` — `GET /v1/verifications/{id}/estimation`
- `client.verifications(id).blockFace({ reason_code, reason })` — `POST /v1/verifications/{id}/blocked-face`
- `client.verifications(id).erasePersonalData({ reason_code, reason })` — `DELETE /v1/verifications/{id}/personal-data` (resolves to the verification; final statuses only)
- `client.verifications(id).setTestOutcome({ status, reason, document })` — `POST /v1/verifications/{id}/test-outcome` (test workspaces only)
- `client.webhookSubscriptions().create(body)` — `POST /v1/webhook-subscriptions`
- `client.webhookSubscriptions().list()` — `GET /v1/webhook-subscriptions`
- `client.webhookSubscriptions().delete(id)` — `DELETE /v1/webhook-subscriptions/{id}` (resolves to `null`)

Request bodies use **snake_case** keys to match the ProofAge API. `callback_url` is optional — if omitted, the verification result is available via polling or webhook.

### Listing verifications

Newest first, filtered by `status` and `external_id`, a page of `limit` (1-100, default 20) at a time:

```typescript
let cursor: string | undefined;
do {
  const page = (await client.verifications().list({ status: ['approved', 'declined'], limit: 100, cursor }))!;
  for (const verification of page.data) {
    console.log(verification.id, verification.status);
  }
  cursor = page.next_cursor ?? undefined; // null on the last page
} while (cursor);
```

To walk every page, use the async iterator; breaking out of the loop sends no further request:

```typescript
for await (const verification of client.verifications().listAll({ status: 'approved' })) {
  console.log(verification.id);
}
```

By hand, send the same filters with every `cursor`. The query string is signed exactly as the API
normalises it (sorted keys, RFC 3986 encoding), so nothing needs to be encoded by hand.

### Matching expected details

On an Identity (KYC) workspace, send the name and date of birth you expect and ProofAge compares them with the ID document ([guide](https://docs.proofage.net/integration/expected-details)):

```typescript
const { id } = (await client.verifications().create({
  external_id: 'student-4821',
  expected_details: { first_name: 'Jane', last_name: 'Doe', date_of_birth: '2001-02-03' },
}))!;

// later, or from the webhook payload
const verification = (await client.verifications(id).get())!;
verification.expected_details?.result; // 'match' | 'partial' | 'mismatch' | 'not_compared' | null
```

By default a mismatch leaves a live verification in `review` with a `reason`, for your team to decide: act on the webhook.

### Testing each outcome

In a **test workspace**, finish a verification with the outcome you want to test, without going
through the widget. The decision webhooks are sent as for a real decision:

```typescript
const { id } = (await client.verifications().create({ external_id: 'user-42' }))!;
const verification = await client.verifications(id).setTestOutcome({ status: 'declined' });
// status: 'approved' | 'declined' | 'review' | 'resubmission_requested'
```

Nobody reads a document in a test workspace, so in a document check every outcome but `review`
fills it with made-up values. Pass `document` to choose some of them, for instance a person of a
given name and age; the values left out stay made up (with `review`, only to rehearse a mismatch of
expected details):

```typescript
await client.verifications(id).setTestOutcome({
  status: 'approved',
  document: { first_name: 'Jane', last_name: 'Doe', date_of_birth: '2001-02-03' },
});
```

A live workspace throws a `ProofAgeError` with `code` `TEST_WORKSPACE_ONLY`; a verification that
is already final throws a `ValidationError` with `code` `INVALID_STATUS`.

### Webhook subscriptions

Subscribe extra URLs to the decision webhooks, beside the workspace webhook URL set in the console
(REST hooks, as Zapier uses them). A workspace can have up to 50.

```typescript
const subscription = (await client.webhookSubscriptions().create({
  url: 'https://example.com/proofage/webhook',
  statuses: ['approved', 'declined'], // omit or null for every decision status
  include_document_data: false,       // the default: no document, fingerprint_signals or performed_by
}))!;

const { data } = (await client.webhookSubscriptions().list())!;

await client.webhookSubscriptions().delete(subscription.id);
```

Deliveries have the same body, headers and signature as the workspace webhook (verify them with
the helpers below), carry only `status.updated` events, and leave out the personal data unless
`include_document_data` is true. A delivery answered with `410 Gone` deletes the subscription. A
51st subscription throws a `ValidationError` with `code` `WEBHOOK_SUBSCRIPTION_LIMIT`.

### Server-side capture flow

When your backend collects the images itself instead of sending the person to the hosted `url`:

```typescript
import { readFile } from 'node:fs/promises';

const { id } = (await client.verifications().create({ external_id: 'user-42' }))!;
const verification = client.verifications(id);

const consent = (await client.workspace().getConsent())!;
await verification.acceptConsent({
  consent_version_id: consent.id,
  text_sha256: consent.text_sha256,
});

await verification.uploadMedia({ type: 'selfie', file: await readFile('selfie.jpg'), filename: 'selfie.jpg' });
await verification.uploadMedia({
  type: 'document',
  side: 'front',            // 'front' | 'back'
  document: 'passport',     // 'id' | 'driver_license' | 'passport' | 'residence_permit'
  file: await readFile('passport.jpg'),
  filename: 'passport.jpg',
});

await verification.submit();
```

A rejected image throws a `ValidationError` whose `code` says why (e.g. `FACE_NOT_FOUND`).

### Downloading media

```typescript
const result = await client.verifications(id).document();
for (const media of result?.media ?? []) {
  if (media.url === null) continue; // purged or past retention
  await client.verifications(id).downloadMediaTo(media.id, `./${media.type}.jpg`);
}
```

### Face re-verification

Check that the person in front of the camera is the one who passed an earlier ID verification, with a selfie only:

```typescript
const reverification = await client.verifications().create({
  external_id: 'student-42',
  reference_verification_id: kycVerificationId, // an approved document verification of the same workspace
});
// Send the person to reverification.url; the decision arrives by webhook.

// Later: the webhook payload carries the result, and so does find().
const result = await client.verifications().find(reverification!.id);
console.log(result?.reauth); // { reference_verification_id, reference_verified_at }
```

The selfie is compared 1:1 with the reference's face and decided on the spot: `approved`, or `declined` with `reference.face.mismatch` (`reference.unavailable` if the reference was erased in the meantime). It is not billed, the person takes it in the hosted page (the headless consent, media and submit calls answer `409 REAUTH_HOSTED_ONLY`), and `reauth` is on re-verifications only. Refusals throw: `404 REFERENCE_VERIFICATION_NOT_FOUND`, `422 REFERENCE_NOT_APPROVED`, `REFERENCE_NOT_SUPPORTED` or `REFERENCE_UNAVAILABLE`, and `429 REAUTH_RATE_LIMITED` (more than 10 for one reference in 24 hours; unlike `RATE_LIMIT` it does not clear within seconds, so the SDK throws it at once and does not retry it). See the [Face re-verification guide](https://docs.proofage.net/integration/face-reverification).

### Blocking a face

```typescript
await client.verifications(id).blockFace({
  reason_code: 'presentation_attack', // see BLOCK_FACE_REASON_CODES
  reason: 'Selfie was a photo of a screen',
});
```

Send `reason_code` whenever a person made the decision; blocklist reporting counts it.

### Erasing personal data

```typescript
const verification = await client.verifications(id).erasePersonalData({
  reason_code: 'customer_request', // see ERASURE_REASON_CODES
  reason: 'one-time public demo session',
});
console.log(verification?.erasure); // { erased_at, scope: 'personal_data', reason, requested_via: 'customer' }
```

Removes the images, recordings, document fields, analysis results and device data of an `approved`,
`declined`, `abandoned` or `expired` verification. The status, dates and the fact of the erasure stay,
and no webhook is sent. A repeat call answers with the verification again. A `409` (`statusCode`)
means the pipeline is still finishing or another erasure is running: retry in about 3 seconds.

Every method is fully typed (see `src/types.ts` / the package's type definitions), and the exact request/response shape of each endpoint is documented in `AGENTS.md` and the bundled `openapi.json`.

## Webhooks

ProofAge sends `POST` requests with HMAC headers:

| Header | Description |
|--------|-------------|
| `X-Auth-Client` | Your workspace API key |
| `X-HMAC-Signature` | HMAC-SHA256 hex digest of `{timestamp}.{rawJsonBody}` |
| `X-Timestamp` | Unix timestamp (seconds) |
| `X-ProofAge-Webhook-Delivery-Id` | Delivery id — the same on every automatic retry of one delivery, so use it to de-duplicate (a manual resend from the console gets a new id); it is not signed |

### Drop-in handler (recommended)

One-liner for Next.js App Router, Hono, Cloudflare Workers, or any framework with a standard `Request`:

```typescript
import { webhookHandler } from '@proofage/node';

// Keys and tolerance resolve from env automatically
export const POST = webhookHandler(async (payload, delivery) => {
  // Read `event` first. An absent `event` is read as `status.updated`.
  if (delivery.event === 'data.updated') {
    // Someone corrected document fields: `payload.document` has the new values and
    // `payload.changed_fields` the names. The status is unchanged, so this is not a decision.
    return;
  }
  console.log(delivery.verificationId, delivery.status, delivery.reason, delivery.deliveryId);
  // your business logic: update DB, send email, etc.
});
```

Returns `200` on success, `401` on invalid signature, `400` on invalid JSON, `413` for a body over
`maxBodyBytes` (default 1 MiB, refused before any hashing and never read past the limit), `500` if
your callback throws.

### Manual verification

For full control or non-standard frameworks:

```typescript
import { verifyWebhookSignature } from '@proofage/node';

const rawBody = await request.text();

verifyWebhookSignature({
  rawBody,
  signature: request.headers.get('x-hmac-signature'),
  timestamp: request.headers.get('x-timestamp'),
  authClient: request.headers.get('x-auth-client'),
  // apiKey and secretKey resolve from env if omitted
});

const payload = JSON.parse(rawBody);
```

`verifyWebhookSignature()` checks the raw body first. If that fails, it also accepts a signature
over the body's JSON re-encoding (a proxy or framework that re-serialised the JSON), but only for
bodies up to 128 KiB; a larger body is checked against its raw bytes only. It does not limit the
body you pass: cap it where you read it (`handleWebhook()` and `webhookHandler()` do).

### verifyWebhook

`verifyWebhook()` verifies and parses in one synchronous call. It takes web `Headers` or a plain object
(Node's `IncomingMessage.headers`) and returns the event, with the delivery id:

```typescript
import { verifyWebhook } from '@proofage/node';

const delivery = verifyWebhook({ rawBody, headers: request.headers });
// delivery.event ('status.updated' when the payload has none), .status, .reason (nullable),
// .deliveryId (null when the header is absent), .verificationId, .payload
```

It throws `WebhookVerificationError`; a signed body that is not a JSON object is `INVALID_PAYLOAD`.

### Testing your handler

`buildSignedWebhook()` builds the signed request ProofAge would send, so a handler can be tested without ProofAge:

```typescript
import { buildSignedWebhook } from '@proofage/node';

const { body, headers } = buildSignedWebhook({ payload, secretKey, apiKey });
const response = await handler(new Request('http://localhost/webhook', { method: 'POST', headers, body }));
```

### Mid-level helper

`handleWebhook()` verifies + parses in one call, returns a result object:

```typescript
import { handleWebhook } from '@proofage/node';

const { verified, payload, delivery, error } = await handleWebhook(request, { maxBodyBytes: 1024 * 1024 });
if (!verified) {
  return new Response(null, { status: 401 });
}
// payload is typed as WebhookPayload; delivery is the event with its delivery id
```

## Reasons and statuses

`reasonInfo(code)` returns `{ code, outcome, scope }` for a published reason code and `null` for one this version does not know (handle `null`). `isFinal(status)`, `isApproved(status)` and `needsResubmission(status)` read the status; unknown values are false, never an error. `reason` is nullable on every status. The statuses and reasons are generated from the API spec: `VERIFICATION_STATUSES`, `LIST_VERIFICATIONS_STATUSES`, `WEBHOOK_SUBSCRIPTION_STATUSES` and `REASON_CODES`. Any other string is passed through, so a status added later works without a release.

## CLI

Verify your setup from the terminal:

```bash
npx @proofage/node verify-setup
```

Reads `PROOFAGE_API_KEY`, `PROOFAGE_SECRET_KEY`, and `PROOFAGE_BASE_URL` from `.env.local` / `.env` automatically. Auto-skips TLS verification for local dev domains (`.test`, `.local`, `localhost`).

## Errors

Every error extends `ProofAgeError`, so one `catch` handles them all.

- `ProofAgeError` — any API error: `statusCode`, `message`, `code` (the API's error code, e.g. `PAYMENT_METHOD_REQUIRED`, when sent), `errorData` (the parsed error detail — for a 402 it includes `free_verifications_remaining`, `trial_ends_at`, `trial_active`) and `responseBody`. Thrown itself for a status with no narrower class (418, say), and when a 2xx response is not JSON, which usually means `baseUrl` is wrong.
- `BadRequestError` — HTTP 400
- `AuthenticationError` — HTTP 401
- `PaymentRequiredError` — HTTP 402
- `PermissionError` — HTTP 403
- `NotFoundError` — HTTP 404
- `ConflictError` — HTTP 409
- `ValidationError` — HTTP 422 (`getErrors()` returns field errors; `code` is set for image rejections such as `FACE_NOT_FOUND` and for a reference that cannot be re-checked, such as `REFERENCE_NOT_APPROVED`)
- `RateLimitError` — HTTP 429; `retryAfter` is the wait in seconds, or `null`
- `ServerError` — HTTP 5xx
- `NetworkError` — no HTTP response (DNS, connection, timeout); the runtime's own error is `cause`
- `WebhookVerificationError` — invalid or missing webhook signature / headers

## Additional Resources

- **Platform:** https://proofage.net
- **Live Demo:** https://demo.proofage.net
- **Laravel Package:** `proofage/laravel-client` on Packagist

### Integrations for other platforms

| Platform | Repository | Use-case |
|---|---|---|
| **Node.js** | this repo | Node.js age verification client — HMAC-signed API calls, webhook verification for Express, Hono, Next.js and other Node.js frameworks |
| **WordPress** | [ProofAge/wordpress-plugin](https://github.com/ProofAge/wordpress-plugin) | Age gate plugin for WordPress — WooCommerce age verification, age-restricted pages, adult content gating |
| **Laravel** | [ProofAge/laravel-client](https://github.com/ProofAge/laravel-client) | Laravel age verification client — HMAC-signed API calls, webhook handling, middleware for age-restricted routes |
| **Next.js** | [ProofAge/demo](https://github.com/ProofAge/demo) | Full-stack age verification demo with JS SDK, server routes, and webhook receiver |

## License

MIT
