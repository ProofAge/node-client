# ProofAge Node Client — API contract for agents

Implements ProofAge SDK standard v3 (https://github.com/ProofAge/sdk-standard/tree/v3). Nothing of the standard's SHOULD list is skipped: `verifications().listAll()` is the auto-pagination iterator and `webhookHandler()` is the framework helper that verifies webhooks.

This package wraps the ProofAge v1 HTTP API. Methods on `client.workspace()`,
`client.verifications(id)` and `client.webhookSubscriptions()` return decoded JSON, typed by the interfaces in `src/types.ts`
(and re-exported from the package root). A machine-readable spec ships at `openapi.json`
(authoritative for endpoints and request bodies; it describes most response bodies too, and
where it does not, the response interfaces below are authoritative).

All requests send `X-API-Key`, `X-Timestamp` and `X-HMAC-Signature`. Request bodies use **snake_case** to
match the API. A single object is never wrapped in `data`; the list endpoints answer
`{ data: [...] }` (plus `next_cursor` on `GET /verifications`).

Every request also identifies the SDK: `X-ProofAge-Sdk: node/<package version>` (wrapper
packages prepend their own `<name>/<version>` tokens via the `sdkTokens` option, outermost
first, space-separated; the `node/<version>` token is always last) and `User-Agent:
ProofAge-Node/<package version> (<runtime> <runtime version>)` (Node, Deno, Supabase-Edge, Bun, Cloudflare-Workers or Vercel-Edge) unless `userAgent` is set. Neither
header is signed.

`baseUrl` is the API **origin without the version**: `https://api.proofage.net` (the default).
The client appends `/{version}` (default `v1`) itself, so requests go to
`https://api.proofage.net/v1/...`. A trailing `/v1` on `baseUrl` (as in the OpenAPI `servers`
entry) is stripped; a value that is not an absolute http(s) URL throws at construction.
The former host `https://api.proofage.xyz` still answers identically (same keys, same
signatures), so a `baseUrl` pinned to it keeps working.

## Errors

Every non-2xx response throws, and so does a request that gets no response. Every error class
extends `ProofAgeError`, which carries `statusCode` (0 when there was no HTTP response), `message`,
`code` (the API's machine-readable code, when sent), `errorData` and the raw `responseBody`. One
class per kind:

| Kind | Class | Status | Adds |
| --- | --- | --- | --- |
| bad request | `BadRequestError` | 400 | |
| authentication | `AuthenticationError` | 401 | |
| payment required | `PaymentRequiredError` | 402 | |
| permission | `PermissionError` | 403 | |
| not found | `NotFoundError` | 404 | |
| conflict | `ConflictError` | 409 | |
| validation | `ValidationError` | 422 | `getErrors()` (field errors) |
| rate limit | `RateLimitError` | 429 | `retryAfter`: seconds, or `null` |
| server | `ServerError` | 5xx | |
| network / timeout | `NetworkError` | none (`statusCode` 0) | `cause`: the runtime's own error |
| webhook verification | `WebhookVerificationError` | | `code`, `httpStatus` |

Any other status (418, say) throws `ProofAgeError` itself. `NetworkError.cause` is the runtime's own
error (undici's `TypeError: fetch failed` with its socket error inside, an `AbortError`); the SDK's
timeout says so in the message. `RateLimitError.retryAfter` is in whole seconds, rounded up, and is
`null` when the API sent no `Retry-After` (always for `REAUTH_RATE_LIMITED`). The cap on a wait is the
`retryAfterCap` option (seconds, default 60, or `PROOFAGE_RETRY_AFTER_CAP`).

| Kind | When | Carries |
| --- | --- | --- |
| bad request | 400 | error code |
| authentication | 401 | error code |
| payment required | 402 | error code |
| permission | 403 | error code |
| not found | 404 | error code |
| conflict | 409 | error code |
| validation | 422 | field errors, and the error code when the body has one |
| rate limit | 429 | the wait from `Retry-After`, in seconds, or nothing when the API sent none; the error code when the body has one |
| server | 5xx | status, and the error code when the body has one |
| network / timeout | no HTTP response | the underlying error as its cause |
| webhook verification | rejected webhook | reason code |

Every kind, the webhook verification error included, descends from the SDK's one base error, so catching the base catches them all. A failure below HTTP is always wrapped in the network kind, with the original error kept as its cause.

The error code is the API's machine-readable `code`, for example `INVALID_SIGNATURE`. The API adds codes without an SDK release: branch on the ones you know and handle the rest by kind.

A 429 whose `Retry-After` is at most the cap (60 seconds by default, set in the client options) is waited out and retried by the SDK. Above the cap the rate-limit error is raised at once, carrying the wait. In code that serves a request, or in a job with a short timeout, lower the cap or catch the rate-limit error and use its wait.

The API uses four error body shapes; the client reads all of them:

- `{ error: { code, message } }` — most errors (401 auth, 429 `RATE_LIMIT`, submit 422, media download 404, `403 TEST_WORKSPACE_ONLY` and `422 INVALID_STATUS` on a test outcome, `422 WEBHOOK_SUBSCRIPTION_LIMIT`, and on an erasure `422 VERIFICATION_NOT_FINAL`, `403 VERIFICATION_MISMATCH` and `409 VERIFICATION_PROCESSING` / `ERASURE_IN_PROGRESS`). `errorData` is the inner object.
- `{ code, message, ...extra }` — flat: `402 PAYMENT_METHOD_REQUIRED` (extra: `free_verifications_remaining`, `trial_ends_at`, `trial_active`) and media-quality rejections on upload (`422`, e.g. `FACE_NOT_FOUND`; `500 VALIDATION_SERVICE_UNAVAILABLE`). `errorData` is the whole body.
- `{ message, errors }` — request validation (`422`). `code` is undefined; `getErrors()` has the fields.
- `{ message }` — `403` (verification not in your workspace) and `404` (`Resource not found`, e.g. an unknown webhook subscription).

Ids in a path are percent-encoded as one segment each (a slash in an id never makes a second segment). An empty id, `.` and `..` throw `TypeError` before anything is sent.

A 2xx response with an empty body resolves to `null`; a non-empty 2xx body that is not JSON
throws `ProofAgeError` (almost always a `baseUrl` pointing at a website rather than the API).

Retries: GETs retry on 408, 429, 5xx, timeouts and network errors. A create call (`verifications().create()`, `webhookSubscriptions().create()`) carries an `Idempotency-Key`, so it is retried like a GET, and also on `409 IDEMPOTENCY_KEY_IN_PROGRESS` (waits for `Retry-After`, which is 1 s): every attempt sends the same key and a fresh `X-Timestamp` and signature. Before any re-attempt of a non-GET/HEAD request the client waits until its clock is in a later whole second than the previous attempt's `X-Timestamp` (a signature covers whole seconds, and a repeated one is refused as `REPLAYED_REQUEST`). On `401 TIMESTAMP_OUT_OF_RANGE` (any method, media downloads included) with a parseable `Date` header, the client stores the offset between the server's time and its own clock for the life of the instance, applies it to every later `X-Timestamp`, and resends that request once, same `Idempotency-Key`, not counted in `retryAttempts`; without a `Date` header, or on a second `TIMESTAMP_OUT_OF_RANGE`, it throws. Any non-GET request answered `401 REPLAYED_REQUEST` (two identical requests signed in the same second share a signature; the server refuses the second before processing it) waits for the next whole second, is signed again and sent once more with the same `Idempotency-Key`, even with `retryAttempts: 1`; that resend is not counted in `retryAttempts`, and a second `REPLAYED_REQUEST` throws. Other POSTs and DELETEs retry
**only** on 429 and on network errors raised before the request was sent (DNS failure,
connection refused) — never on 5xx or timeouts, where the server may already have created the
verification, stored the upload, set the test outcome, erased the verification or created/deleted the subscription. `Retry-After` is read as whole seconds (digits only) or an HTTP-date; anything else counts as absent. A 429 is retried the same way on every method, GET included: it waits for `Retry-After` when present and not above `retryAfterCap` (a longer wait throws `RateLimitError` at once, with the wait in `retryAfter`), else `retryDelay × attempt`; `REAUTH_RATE_LIMITED` is thrown at once with `retryAfter` `null`. `erasePersonalData()` follows the POST and DELETE rules and nothing more: it is retried after a 429 or a request that never left, never after a 409, a 5xx or a request that may have arrived. `retryAttempts` (default 3) counts the requests that are not an uncounted resend.

## Auth / HMAC

- `X-API-Key`: workspace API key (plaintext; the server SHA256-hashes it).
- `X-Timestamp`: current Unix time in seconds, sent on every request and signed as a prefix of the
  canonical string below: `{X-Timestamp}.` + canonical. The server accepts it within 300 s of its
  clock and accepts a timestamped request other than GET/HEAD **once**, so the client stamps and
  signs again on every attempt, retries included (a signature is never reused). Errors (all
  `AuthenticationError`, 401): `TIMESTAMP_OUT_OF_RANGE` (not Unix seconds, or more than 300 s from
  the server's clock: fix the host's clock), `REPLAYED_REQUEST` (the same signature was already
  used), `TIMESTAMP_REQUIRED` (the workspace requires `X-Timestamp`; the SDK always sends it). The
  `clock` option (`() => milliseconds`) replaces `Date.now` for tests. `generateHmacSignature()` and
  `generateHmacSignatureForFiles()` take the timestamp as an optional last argument; without it they
  produce the legacy signature.
- `X-HMAC-Signature`: hex HMAC-SHA256 with the workspace secret key over a canonical string:
  - JSON / no-file requests: `METHOD + /{version}/{path} + rawJsonBody` (direct concatenation, no delimiter).
    A query string is part of the path: `METHOD/{version}/{path}?{query} + rawJsonBody`, where `{query}` is
    the query as the server normalises it (Symfony `Request::normalizeQueryString()`): keys sorted, keys and
    values `rawurlencode`d (RFC 3986: space `%20`, comma `%2C`). The client sends that exact string in the
    URL and signs it; `null`/`undefined` parameters are not sent. E.g.
    `GET/v1/verifications?external_id=user%2042&limit=5&status=approved%2Cdeclined`.
  - Multipart (file) requests: `METHOD/{version}/{path}\n{fields}\n{comma-joined sorted sha256(file) hashes}`,
    where `{fields}` is PHP `http_build_query(ksort($fields), '', '&', PHP_QUERY_RFC3986)` — keys
    sorted, values `rawurlencode`d (so `! ' ( ) *` are percent-encoded too). The server signs the
    text fields exactly as it receives them, so the client signs exactly what it sends: `null`/
    `undefined` fields are dropped, numbers are `String(n)`, booleans `"1"`/`"0"`, objects and
    arrays JSON strings. Golden vectors: `tests/sdk-standard/fixtures/hmac-vectors.json`.

## Endpoints

### GET /workspace — `client.workspace().get()` → `WorkspaceInfo`
Request: none.
Response: `{ id: string, name: string, flow_type: string, mode: string, age_mode: string|null, age_threshold: number|null, verification_type: string, redirect_url: string|null, webhook_url: string|null, webhook_include_document_data: boolean, allow_expired_documents: boolean, allow_duplicate_accounts: boolean, privacy_mode: string, private_discard_media: boolean|null, private_skip_device_signals: boolean|null }`. `webhook_include_document_data: false` means webhooks to `webhook_url` leave out `document`, `fingerprint_signals` and `manual_moderation.performed_by`, and no `data.updated` is sent there. `privacy_mode` is `private` or `protected`. `private_discard_media: true` means photos, video and document data are deleted right after the decision; `private_skip_device_signals: true` means no device fingerprint, IP address or device data is collected; both are `null` in Protected mode. Read-only: the settings are changed in the console or through the MCP server.

### GET /consent — `client.workspace().getConsent()` → `ConsentInfo`
Request: none.
Response: `{ id: number, version: number, text_sha256: string, url: string }` (`version` is informational: accept consent with `id` and `text_sha256`)

### POST /verifications — `client.verifications().create(body)` → `CreatedVerification`
Idempotent: the call sends an `Idempotency-Key` header, a fresh UUID v4 unless you pass `create(body, { idempotencyKey })` (1-255 printable ASCII characters, no spaces; others throw `TypeError` before sending). The same key and the same request within 24 hours returns the first response (`Idempotent-Replayed: true`) instead of creating a second verification, so a retry after a 5xx, a timeout or a dropped connection is safe. Errors: `400 IDEMPOTENCY_KEY_INVALID`; `409 IDEMPOTENCY_KEY_REUSED` (same key, different request); `409 IDEMPOTENCY_KEY_IN_PROGRESS` (the first call is still running, `Retry-After: 1`; the SDK waits and retries it). Only responses below 500 are stored. Pass your own key when you repeat a call yourself (a job that may run twice) and keep it with the job.
Request: `{ callback_url?: url(<=2048), external_id?: string(<=255), external_metadata?: object, metadata?: object, reference_verification_id?: uuid, expected_details?: ExpectedDetailsInput }`. `external_id` and `callback_url` are kept only when the request is signed (the client signs every request). `reference_verification_id` makes the session a **face re-verification** (see below).
Response (`201`): `{ id: string, external_id: string|null, external_metadata: object|null, redirect_url: string|null, status: string, reason: string|null, duplicate_check: DuplicateCheck, erasure: Erasure|null, privacy_mode: string, private_discard_media: boolean|null, private_skip_device_signals: boolean|null, private_data_deleted_at: string|null, consent_accepted_at: string|null, created_at: string, updated_at: string, reauth?: Reauth, url: string }` — `url` is the hosted session the person opens. `reauth` is present on a face re-verification only.
Errors: `402` flat `{ code: "PAYMENT_METHOD_REQUIRED", message, free_verifications_remaining, trial_ends_at, trial_active }`; `422` `{ message, errors }`; and, only when `reference_verification_id` is sent, the refusals under *Face re-verification*.

`expected_details` (**Identity (KYC) workspaces only**) is the name and date of birth you expect, compared with the ID document: `{ first_name?, last_name?, full_name?, date_of_birth? }`. Send `first_name` with `last_name`, or `full_name` (not both); `date_of_birth` (`YYYY-MM-DD`, past) alone or with either. Refusals: `401 MISSING_SIGNATURE` for an unsigned request (the client always signs); `422` with `errors` under `expected_details` for another workspace type, a face re-verification, an empty object, an unknown field or a half name. The create response does not repeat the details.

The result is on `get()` / `setTestOutcome()` and the webhooks as `expected_details` (the key is absent when none was sent): `{ result, fields: { <each field you sent>: { result, expected, document } } }`. `result` is `match`, `partial` (approved: one of two surnames, or an initial), `mismatch` or `not_compared`, and `null` until a document is compared; the overall one is the worst. `expected` and `document` are `null` after erasure or the retention period, and absent from a webhook without document data. A mismatch never overrides a failed check. When the other checks pass, a mismatch gives `review` (default), `declined` or `approved`, by the workspace setting; `not_compared` gives `review` or `approved`, never `declined`. The `reason` is `expected_details.name.mismatch`, `expected_details.date_of_birth.mismatch` or `expected_details.not_compared`. A live `review` waits for your team (console **Needs review**, or the MCP server) after the person has seen the final screen: act on the webhook.

- `DuplicateCheck`: `{ checked: boolean, duplicate_count: number, duplicates: [ { verification_id: string, external_id: string|null, similarity_score: number, verified_at: string|null } ] }` — always present.
- `Reauth`: `{ reference_verification_id: string|null, reference_verified_at: string|null }` — the `reauth` key exists on face re-verifications only; every other verification has no `reauth` key at all (check `'reauth' in v`, not `v.reauth === null`).
- `Erasure`: `{ erased_at: string, scope: "personal_data", reason: string|null, requested_via: "customer"|"proofage"|"retention"|null }` — `null` until the verification's personal data is erased. `reason` is an erasure reason code (`data_subject_request`, `customer_request`, `retention_policy`, `test_data`, `other`) or null if unrecorded.
- Privacy (always present): `privacy_mode`, `private_discard_media` and `private_skip_device_signals` as on the workspace, with the values the verification was created with. `private_data_deleted_at` is when Private mode finished deleting the photos, video and document data, normally within a minute of the final status; `null` until then, and always `null` in Protected mode and when `private_discard_media` is `false`. The decision webhook is sent first, so a read from your webhook handler can still get `null`: read again a minute later. This deletion does not set `erasure`, because it is not an erasure. If you erase the data first, `erasure` is set and the date stays `null`.

### GET /verifications — `client.verifications().list(params?)` → `VerificationList`
Query (`ListVerificationsParams`): `{ status?: ListVerificationsStatus | (ListVerificationsStatus | string)[] | string, external_id?: string(<=255), limit?: number(1-100, default 20), cursor?: string }`. `status` is one or more of `created`, `started`, `submitted`, `resubmission_requested`, `approved`, `declined`, `abandoned`, `expired`, `review` (`LIST_VERIFICATIONS_STATUSES`, offered as constants: any other string is passed through to the API, which is the judge); an array is sent comma-separated, and a comma-separated string is sent as is. `documents_required` is not a filter value: such a verification is stored as `started`. `external_id` is an exact, case-sensitive match.
Response: `{ data: Verification[], next_cursor: string|null }` — the workspace's verifications, newest first, each in the shape `GET /verifications/{verification}` returns. Pass `next_cursor` as `cursor` for the next page, with the same filters; it is `null` on the last page.
Errors: `422` `{ message, errors }` for an unknown status or an out-of-range `limit`.

`client.verifications().listAll(params?)` is an async generator over every page, with the same filters: it follows `next_cursor` until it is `null`, asks for the next page only when the loop wants another item, so breaking out sends no further request, and starts from `params.cursor` when given. A page that repeats a cursor throws `ProofAgeError` instead of looping for ever; an error on any page reaches the caller.

```ts
for await (const v of client.verifications().listAll({ status: ['approved', 'declined'], limit: 100 })) {
  /* each v is a Verification */
}
```

By hand, one page at a time:

```ts
let cursor: string | undefined;
do {
  const page = (await client.verifications().list({ status: ['approved', 'declined'], limit: 100, cursor }))!;
  for (const v of page.data) { /* ... */ }
  cursor = page.next_cursor ?? undefined;
} while (cursor);
```

### GET /verifications/{verification} — `client.verifications(id).get()` / `client.verifications().find(id)` → `Verification`
Request: none.
Response: same as create **without** `url` (`duplicate_check` and `erasure` included; `reauth` on a face re-verification).

### Face re-verification — `client.verifications().create({ reference_verification_id, ... })`
Confirms that the person is the one who passed an earlier ID verification. Create the session with `reference_verification_id`: the `id` of an **approved, document-based verification of the same workspace** (a KYC, or an age verification done with a document; not an age estimation by selfie, not another re-verification). The person opens `url` and takes a selfie with the workspace's liveness check; no document is asked for. The selfie is compared 1:1 with the face of the reference verification and decided automatically: `approved` when it is the same person (ProofAge applies its own threshold, which is not exposed), `declined` with reason `reference.face.mismatch` when it is not, `declined` with `reference.unavailable` when the reference was erased or reversed in the meantime. There is no manual review of a re-verification. Liveness and anti-spoof reasons are the usual `selfie.*` ones.
- Not billed, in live workspaces too. The request must be HMAC-signed (the client always signs). The person completes it in the hosted page only: `POST .../consent`, `.../media` and `.../submit` answer `409 REAUTH_HOSTED_ONLY` for such a session, so this SDK's headless capture methods do not apply.
- The result is in the webhook and in `get()` / `find()` / `list()` as `reauth: { reference_verification_id, reference_verified_at }`. `reference_verified_at` is when the reference was approved. Nothing of the reference's document is returned: the webhook's `document` fields are all `null`, and there is no `fingerprint_signals`. Webhook subscriptions (Zapier-style) never receive re-verifications; the workspace webhook URL does.
- In a **test** workspace nothing is analysed: the reference need not hold a face, the session goes to `review` on submit like any test session, and `setTestOutcome()` decides it. No similarity or score is produced or returned.
- `external_id`, `external_metadata`, `metadata` and `callback_url` work as on any session; `external_id` is yours and is not compared with the reference's.
- Refusals when `reference_verification_id` is sent (all `{ error: { code, message } }`): `401 MISSING_SIGNATURE` (unsigned), `404 REFERENCE_VERIFICATION_NOT_FOUND` (not in this workspace; the answer is the same when it exists in another one), `422 REFERENCE_NOT_APPROVED`, `422 REFERENCE_NOT_SUPPORTED` (not a document verification), `422 REFERENCE_UNAVAILABLE` (the reference was erased, or its face data was deleted at the end of its retention period), `429 REAUTH_RATE_LIMITED` (more than 10 re-verifications of one reference in a rolling 24 hours). The 422 ones are `ValidationError`, the others `ProofAgeError`/`AuthenticationError`; read `code`. `429 REAUTH_RATE_LIMITED` is not cleared by waiting seconds, so the SDK throws it at once without retrying; show it to a person or try again later.

### POST /verifications/{verification}/consent — `client.verifications(id).acceptConsent(body)` → `AcceptConsentResult`
Request: `{ consent_version_id: number, text_sha256: string(64 hex) }`: the `id` and `text_sha256` from `getConsent()`.
Response: `{ consent_version_id: number, consent_accepted_at: string }`

### POST /verifications/{verification}/media — `client.verifications(id).uploadMedia(payload)` (multipart) → `null`
Request (`UploadMediaPayload`): `{ file: Uint8Array|ArrayBuffer (a Node Buffer is a Uint8Array; image, <=10 MB; documents >=200px per edge), filename?: string, type: "selfie"|"document", side: "front"|"back" (required when type=document), document: "id"|"driver_license"|"passport"|"residence_permit" (required when type=document) }`. `null`/`undefined` fields are not sent.
Response: `200` with an **empty body**; the method resolves to `null`. Requires consent accepted first.
Errors: `422` flat `{ code, message }` when the image is rejected (e.g. `FACE_NOT_FOUND`), `422` `{ message, errors }` for invalid fields, `500` flat `{ code: "VALIDATION_SERVICE_UNAVAILABLE", message }`.

### POST /verifications/{verification}/submit — `client.verifications(id).submit()` → `null`
Request: none.
Response: `200` with an **empty body**; the method resolves to `null`. Error: `422 { error: { code, message } }` (e.g. `MISSING_REQUIRED_MEDIA`).

### GET /verifications/{verification}/document — `client.verifications(id).document()` → `VerificationDocument`
Request: none.
Response: `{ document: { type?: DocumentResultType|null, issuing_country?: string|null, issuing_subdivision?: string|null, fields: { first_name: string|null, middle_name?: string|null, last_name: string|null, date_of_birth: string|null, gender?: DocumentGender|null, nationality?: string|null, place_of_birth?: string|null, address?: string|null, document_number: string|null, issue_date?: string|null, expiry_date?: string|null } }, media: [ { id: string, type: "selfie"|"document_front"|"document_back", url: string|null } ], meta: { attempt_id: string|null } }`. `url` is the download endpoint for that media, null once it has been purged or is past retention.

Document semantics. `null` means the field was not read or is not printed on that document (a passport has no address, many cards print no place of birth, the German identity card prints no sex). `type` is an open enum (`passport`, `id`, `driver_license`, `residence_permit`, `other`): handle unknown values; `other` is a readable document that is not an identity card, passport, driving licence or residence permit, such as a health insurance card; `id` is the same value the upload endpoint takes. `issuing_subdivision` is the state or province of issuance as a bare code (`FL` with `US`; up to three uppercase letters or digits) or `null`: it is `null` when `issuing_country` is, filled today for US driving licences and ID cards, present on every workspace, and kept after erasure. `issuing_country` and `nationality` are ISO 3166-1 alpha-2 (`XK` for Kosovo) and can differ, for example on a residence permit. `gender` is `F`, `M` or `X` (an open union); `X` means the document states that the sex is unspecified, and `gender` is `null` on a Mexican voter card or driving licence created before 20 August 2026 17:00 UTC. `date_of_birth`, `issue_date` and `expiry_date` are `YYYY-MM-DD`: a document that prints only the month or year of expiry reports the last day of that period, a partially printed birth or issue date is `null`, and a permanent document (for example `PERMANENTE`) has a `null` `expiry_date`. `place_of_birth` is the printed text. `address` is the printed text as read (trimmed, `null` when empty, not parsed, may contain line breaks). Age workspaces receive only `type`, `issuing_country` and `first_name`, `last_name`, `date_of_birth`, `document_number`; the other seven keys are absent, not `null`, so the typed shape marks them optional.

### GET /verifications/{verification}/media/{media} — `client.verifications(id).downloadMedia(mediaId)` / `downloadMediaTo(mediaId, path)`
Request: none. `{media}` is `media[].id` from document().
Response: the image bytes, `Content-Type` from the file (e.g. `image/jpeg`). `downloadMedia()` returns a web `ReadableStream<Uint8Array>`; `downloadMediaTo(mediaId, path)` streams to disk and returns the path. Check `media[].url` is not null before downloading — null means purged or past retention. The request sends `Accept: application/json, */*;q=0.8` so errors come back as JSON. Error: `404 { error: { code: "MEDIA_NOT_FOUND", message } }`. Downloads never retry an HTTP status, 429 included (the 429 carries `retryAfter`): run them from a queue and let its backoff own the wait. A read error in the returned stream, or while `downloadMediaTo()` reads it, is a `NetworkError` with the runtime's error as `cause`; the local file-system errors of `downloadMediaTo()` (`ENOSPC`, `EACCES`) stay Node's own errors.

### GET /verifications/{verification}/estimation — `client.verifications(id).estimation()` → `AgeEstimation`
Request: none.
Response: `{ verification_id: string, attempt_id: string|null, age_threshold: { minimum: number|null, passed: boolean|null, confidence: number|null }, gender: { value: 0|1|null, confidence: number|null }|null }` (gender value: 0=female, 1=male).

### POST /verifications/{verification}/blocked-face — `client.verifications(id).blockFace({ reason_code, reason })`
Request: `{ reason_code?: BlockFaceReasonCode, reason?: string(<=1000) }`.
Response: `204 No Content` (method resolves to `null`).

### DELETE /verifications/{verification}/personal-data — `client.verifications(id).erasePersonalData({ reason_code, reason })` → `Verification`
Irreversibly erases the verification's personal data: images, recordings, document fields, analysis results and device data. The status, reason, dates, audit trail and the fact of the erasure stay. No webhook is sent. Afterwards `GET /verifications/{id}` carries `erasure: { erased_at, scope: "personal_data", reason, requested_via: "customer" }`, `document()` returns `null` fields and every media item with `url: null`, and the media download answers 404.
Request (`ErasePersonalDataPayload`): `{ reason_code: ErasureReasonCode (ERASURE_REASON_CODES), reason?: string(<=1000) }`. `reason` is required when `reason_code` is `other`.
Response: the verification, same shape as `GET /verifications/{verification}`. A repeat call on an erased verification answers `200` with it again and changes nothing.
Only `approved`, `declined`, `abandoned`, `expired` and live `review` verifications can be erased (an erased review can then only be declined). Errors: `422 { error: { code: "VERIFICATION_NOT_FINAL", message } }` for any other status (`ValidationError`); `422 { error: { code: "VALIDATION_ERROR", message }, errors }` for a missing or unknown `reason_code` or `other` without a `reason`; `403 { error: { code: "VERIFICATION_MISMATCH", message } }` for another workspace's verification; `409 { error: { code: "VERIFICATION_PROCESSING" | "ERASURE_IN_PROGRESS", message } }` with `Retry-After: 3` (`ProofAgeError`, `statusCode` 409): the decision was made a moment ago and the pipeline is finishing, or another erasure of it is running; the SDK does not retry it, call again after about 3 seconds. Limited to 60 calls a minute per workspace (a 429 is retried).

### POST /verifications/{verification}/test-outcome — `client.verifications(id).setTestOutcome({ status, reason, document })` → `Verification`
**Test workspaces only.** Finishes the verification with `status` without a person going through the widget, so an integration's handling of each outcome can be tested end to end. A verification nobody has opened is moved through `started` and `submitted` first, so the outcome is the only decision webhooks are sent for. Works from `created`, `started`, `submitted`, `review` and `resubmission_requested`.
Request (`SetTestOutcomePayload`): `{ status: "approved"|"declined"|"review"|"resubmission_requested" (TEST_VERIFICATION_OUTCOMES), reason?: string(<=1000)|null, document?: TestOutcomeDocument }`. `reason` is a note kept with a `resubmission_requested` outcome in the verification's history, not the decision `reason` code.
`document`: nobody reads a document in a test workspace, so in a document check every outcome but a plain `review` fills it with made-up values (last name `SAMPLE`, a document number starting `TEST`), which `document()` and the webhooks carry. `TestOutcomeDocument` chooses some of them; keys left out stay made up. Keys, all optional, string or `null`: `type` (`passport`|`id`|`driver_license`|`residence_permit`|`other`), `issuing_country` (ISO alpha-2), `issuing_subdivision` (such as `FL`), `first_name`, `middle_name`, `last_name`, `date_of_birth` (`YYYY-MM-DD`), `gender` (`F`|`M`|`X`), `nationality` (ISO alpha-2), `place_of_birth`, `address`, `document_number`, `issue_date`, `expiry_date`. Age workspaces take only `type`, `issuing_country`, `issuing_subdivision`, `first_name`, `last_name`, `date_of_birth`, `document_number`. Refused for a check that reads no document, and with `review` unless the verification has `expected_details` and the document would send it to review: that is how to rehearse a mismatch (`422` otherwise).
Response: the verification, same shape as `GET /verifications/{verification}`.
Errors: `403 { error: { code: "TEST_WORKSPACE_ONLY", message } }` in a live workspace (`ProofAgeError`); `403 { message }` for a verification of another workspace; `422 { error: { code: "INVALID_STATUS", message } }` when the verification is already final (`ValidationError`); `422 { message, errors }` for an invalid field. Not retried on a 5xx or a timeout.

### POST /webhook-subscriptions — `client.webhookSubscriptions().create(body)` → `WebhookSubscription`
Subscribes a URL to the decision webhooks, in addition to the workspace webhook URL set in the console (REST hooks, e.g. Zapier: subscribe when an automation is turned on, delete when it is turned off). A workspace can have up to 50.
Request (`CreateWebhookSubscriptionPayload`): `{ url: url(http/https, <=2048, public), statuses?: WebhookSubscriptionStatus[]|null, include_document_data?: boolean (default false) }`. `statuses` are from `approved`, `declined`, `resubmission_requested`, `abandoned`, `expired`, `review` (`WEBHOOK_SUBSCRIPTION_STATUSES`, offered as constants: any other string is passed through); omit it or send `null` for all of them. Private, local and cloud-metadata URLs are refused.
Response (`201`): `WebhookSubscription` = `{ id: string, url: string, statuses: string[]|null, include_document_data: boolean, created_at: string }` — `statuses` is `null` when the subscription receives every decision status.
Errors: `422 { error: { code: "WEBHOOK_SUBSCRIPTION_LIMIT", message } }` at 50 subscriptions (`ValidationError`); `422 { message, errors }` for an invalid field. Idempotent like `POST /verifications`: `create(body, { idempotencyKey })`, a fresh UUID v4 key when none is given, retried on a 5xx, a timeout or a dropped connection with the same key; `400 IDEMPOTENCY_KEY_INVALID`, `409 IDEMPOTENCY_KEY_REUSED`, `409 IDEMPOTENCY_KEY_IN_PROGRESS` as above.
Deliveries: the workspace webhook's body and headers (see *Outbound webhook*), `status.updated` events only (never `data.updated`), for the requested statuses. Signed with the secret key that signed the create request while that key exists, then with the active secret key. Unless `include_document_data` is true, the body leaves out `document`, `fingerprint_signals` and `manual_moderation.performed_by`. A delivery answered with `410 Gone` deletes the subscription.

### GET /webhook-subscriptions — `client.webhookSubscriptions().list()` → `WebhookSubscriptionList`
Request: none.
Response: `{ data: WebhookSubscription[] }`, newest first.

### DELETE /webhook-subscriptions/{subscription} — `client.webhookSubscriptions().delete(id)` → `null`
Request: none. Stops the deliveries; deliveries already queued are not sent.
Response: `204 No Content` (method resolves to `null`). Error: `404 { message: "Resource not found" }` for an id not in the workspace. Not retried on a 5xx.

## Enums

- `status` filter on `list()` (`ListVerificationsStatus`, `LIST_VERIFICATIONS_STATUSES`): the stored statuses below, without `documents_required`.
- `status` on `setTestOutcome()` (`TestVerificationOutcome`, `TEST_VERIFICATION_OUTCOMES`): `approved`, `declined`, `review`, `resubmission_requested`.
- `statuses` on a webhook subscription (`WebhookSubscriptionStatus`, `WEBHOOK_SUBSCRIPTION_STATUSES`): `approved`, `declined`, `resubmission_requested`, `abandoned`, `expired`, `review`.
- `status` (`VerificationStatus`): one of `created`, `started`, `submitted`, `resubmission_requested`, `approved`, `declined`, `abandoned`, `expired`, `review`, or `documents_required` (the last is surfaced from the latest attempt's state, not a verification status). The type is an open union: handle unknown values.
- `reason_code` (request field on `erasePersonalData`, the `ErasureReasonCode` union / `ERASURE_REASON_CODES` array): `data_subject_request` (the verified person asked for their data to be erased), `customer_request` (you are erasing it on your own initiative), `retention_policy` (your retention window elapsed), `test_data` (a test or synthetic session), `other` (explain in `reason`, which is then required).
- `reason_code` (request field on `blockFace`, the `BlockFaceReasonCode` union / `BLOCK_FACE_REASON_CODES` array): `presentation_attack` (spoof: screen, print or mask), `fraudulent_document` (forged, edited, or not a real document), `scam_or_abuse` (identity may be genuine — blocked for behaviour on your platform), `underage`, `other` (explain in `reason`). Optional over the API, mandatory in the ProofAge consoles: send it whenever a person made the decision, or the block cannot be told apart from an automated one in reporting.
- `reason` (on `declined` / `resubmission_requested` and a `review` caused by expected details, and in the webhook): a dotted code from the API's reason catalog, always nullable, on every status (a `resubmission_requested` can have none). Typed `Reason` = `ReasonCode | (string & {})`: a code this SDK version does not know stays a plain string. See *Reasons and statuses*.

## Reasons and statuses

The facts come from the `x-proofage` block of the bundled `openapi.json`; `src/facts.generated.ts` is generated from it and never edited by hand.

- `reasonInfo(code)` returns `{ code, outcome, scope }` for a reason code this version knows, and `null` for one it does not (a newer API, `''`, `null`): handle `null`, do not assert it away. `outcome` is `declined`, `resubmission` or `review`; `scope` says what the check was about (`aml`, `selfie`, `document`, `document.front`, `document.back`, `verification`, `reference`, `expected_details`). `REASON_CODES` lists every known code.
- `isFinal(status)` is true for a status the verification never leaves (`approved`, `declined`, `abandoned`, `expired`); `isApproved(status)` and `needsResubmission(status)` name `approved` and `resubmission_requested`. All three are false for an unknown status or `null`.
- `VERIFICATION_STATUSES`, `LIST_VERIFICATIONS_STATUSES` and `WEBHOOK_SUBSCRIPTION_STATUSES` are offered constants. Any other string is passed through unchanged and never validated by the SDK, so a status added later works without a release.
- An unknown status, reason, event or error code never throws while a response or a webhook is read.

## Outbound webhook (ProofAge → your `callback_url` / workspace webhook URL / webhook subscriptions)

Headers: `X-Auth-Client` (api key), `X-Timestamp` (unix seconds), `X-HMAC-Signature`
(= hex HMAC-SHA256 of `{timestamp}.{rawJsonBody}` with the active secret key),
`X-ProofAge-Webhook-Delivery-Id` (the delivery id). Verify with the package's `verifyWebhook` /
`webhookHandler` / `handleWebhook` / `verifyWebhookSignature` helpers.

`verifyWebhook({ rawBody, headers })` is synchronous. `headers` is a web `Headers` or a plain object
such as Node's `IncomingMessage.headers`, with names in any letter case. It returns a
`WebhookDelivery` = `{ deliveryId: string|null, verificationId, event, status, reason: string|null, payload }`:
`event` is `status.updated` when the payload has no `event`, `deliveryId` is the delivery id header (`null`
when absent), and `reason` is nullable. A bad signature, timestamp or key throws
`WebhookVerificationError` (`code`: `MISSING_SIGNATURE`, `MISSING_TIMESTAMP`, `MISSING_AUTH_CLIENT`,
`INVALID_AUTH_CLIENT`, `TIMESTAMP_TOO_OLD`, `INVALID_SIGNATURE`, `CONFIGURATION_ERROR`); a signed body
that is not a JSON object throws one with `INVALID_PAYLOAD` (`httpStatus` 400). `handleWebhook()`
returns the same event as `result.delivery` (`null` unless `verified` and the body is a JSON object), and
the callback of `webhookHandler((payload, delivery) => ...)` gets it as its second argument;
`webhookHandler` answers 400 to a signed body that is not a JSON object.

The signature proves the request came from ProofAge and was not altered. The timestamp window (5 minutes by default) means a captured request cannot be sent again after it. Never skip the check.

Inside the window a captured request still verifies. Two things close that gap: apply status changes idempotently (a status you already hold changes nothing), and, if you want the gap closed completely, remember the signatures you accepted for the length of the window and refuse a repeat.

ProofAge retries a delivery your endpoint did not accept, and signs every retry again with a new timestamp, so a retry carries a different signature. The delivery ID stays the same across automatic retries (a manual resend gets a new one): de-duplicate ProofAge's retries on it. It is not covered by the signature, so it is no defence against a replay.

`handleWebhook(request, { maxBodyBytes })` and `webhookHandler(fn, { maxBodyBytes })` refuse a body
over `maxBodyBytes` (default 1 MiB, `DEFAULT_WEBHOOK_MAX_BODY_BYTES`) before any hashing, without
reading past the limit: `error` starts with `PAYLOAD_TOO_LARGE:` and `webhookHandler` answers 413.
`verifyWebhookSignature` does not cap the body it is given. The signature covers the raw bytes only: a
body that a proxy or framework re-serialised is `INVALID_SIGNATURE`. The body
is typed as `WebhookPayload`:

```
{
  "verification_id": string,
  "event"?: "status.updated"|"data.updated",   // absent = status.updated (a retry of a delivery created before the field existed)
  "status": string,                            // on data.updated: the current status, unchanged
  "external_id": string|null,                  // always present
  "external_metadata": object|null,            // always present
  "reason": string|null,                       // always present; a code only on resubmission_requested, declined, or a review caused by expected details
  "timestamp": string (ISO8601),
  "document"?: { "type"?: ..., "issuing_country"?: string|null, "fields": {...} },  // same object as document() without media; see below. Absent when the workspace's webhook_include_document_data is false
  "reauth"?: { "reference_verification_id": string|null, "reference_verified_at": string|null },  // only on a face re-verification; its document fields are all null
  "expected_details"?: { "result": string|null, "fields": {...} },  // only when the verification was created with expected_details; see above
  "duplicate_detected"?: true,                 // the three duplicate_* keys appear together, only when a duplicate face was found
  "duplicate_count"?: number,
  "duplicate_of"?: { "verification_id": string, "external_id": string|null },
  "changed_fields"?: string[],                 // only on data.updated: names of what the correction changed (document.fields keys, or type, issuing_country, issuing_subdivision), no values
  "fingerprint_signals"?: object,              // ip_address, ip_country_code, ip_timezone, device_timezone, ... when collected; absent when webhook_include_document_data is false
  "manual_moderation"?: {                      // after a console approve/decline
    "action": "approve"|"decline", "reason": string, "source": "tenant_admin"|"landlord_admin",
    "performed_by"?: { "id": number, "name": string|null, "email": string|null, "role": string|null },  // absent on a subscription without include_document_data, or when the workspace's webhook_include_document_data is false
    "source_status"?: string, "source_reason"?: string|null   // approve only
  }
}
```

**Dispatch on `event` first.** `status.updated` is every webhook you already know: the verification moved
to `status`. `data.updated` means someone on the tenant's team corrected document fields the reader got
wrong (console or MCP): `status` is the current one and a correction never changes it, `document` holds the
corrected values and `changed_fields` names what changed. It is not a decision, so update the stored
document fields and leave the verification's status alone; a handler that ignores `event` sees what looks
like a resend of the same status, which it must tolerate anyway (make applying a status idempotent). An absent `event` is read as `status.updated`: `delivery.event` already says so (`payload.event` stays as sent), and an unknown value is ignorable.

`document` is on every decision webhook, whatever the status: the same object `document()` returns
(`type`, `issuing_country`, `fields`), without `media` and `meta`, typed as
`VerificationDocument['document']` and optional because a body sent before it existed, or the body of
a retry after erasure, may lack it. KYC workspaces receive eleven `fields`; age workspaces receive
`first_name`, `last_name`, `date_of_birth` and `document_number` only, the other seven keys being
absent. `null` means not read, not printed, or no document read at all (an age estimate without an ID,
a test workspace, a wallet check); `document` itself is never null on a current body. A resend and a
manual retry carry the document as it is now, an automatic retry the body as first sent; after
erasure only `type` and `issuing_country` remain. A webhook subscription created without
`include_document_data` receives no `document`, no `fingerprint_signals` and no
`manual_moderation.performed_by`, and never a `data.updated` event. The body carries names: verify the signature over
the raw bytes before parsing, and do not log it.

### Testing your handler

`buildSignedWebhook({ payload, secretKey, apiKey, timestamp?, deliveryId? })` returns `{ body, headers }`: the
request ProofAge would send, with `Content-Type`, `X-HMAC-Signature`, `X-Timestamp`, `X-Auth-Client` and
`X-ProofAge-Webhook-Delivery-Id` (a new UUID v4 when `deliveryId` is not given; `timestamp` defaults to now). The
signature covers exactly the bytes of `body`, so post `body` as it is.

```ts
const { body, headers } = buildSignedWebhook({ payload, secretKey, apiKey });
const response = await handler(new Request('http://localhost/webhook', { method: 'POST', headers, body }));
```

## Keeping this in sync

This contract is drift-tested against `openapi.json` via `tests/api-contract.test.ts`, so it
stays aligned with the API. Maintainers refreshing it after an API change: see the SDK
contract-sync runbook in the ProofAge app repo (the single source of truth for all SDKs).

## Releasing (maintainers)

When preparing a release for this package:

- Update the version with `npm version <patch|minor|major> --no-git-tag-version` so both `package.json` and `package-lock.json` stay in sync.
- Run `npm test` and `npm run build` before claiming the release is ready.
- Commit the version bump and code changes together when they are part of the same release.
- Create a git tag that matches the package version, prefixed with `v` (for example, package `0.1.1` -> tag `v0.1.1`).
- Push both the commit and the tag. The npm publish workflow is triggered by `v*` tags.
- Do not run `npm publish` manually unless explicitly requested; the GitHub Actions Trusted Publishing workflow should publish releases.

If npm reports package metadata auto-fixes, run `npm pkg fix`, review the diff, and commit any resulting `package.json` or lockfile changes before tagging.
