# Changelog

Releases before this file are in the git history.

## 0.26.0 - 2027-01-02

Implements ProofAge SDK standard v3.

### Security
- **Breaking:** a webhook signature is now checked against the raw request body only. A body that was parsed and re-serialised before verification (by a proxy, or because your framework hands you parsed JSON) is refused as `INVALID_SIGNATURE`: pass the raw request body. Direct deliveries are unaffected, because ProofAge signs the exact bytes it sends. Before, a signature over the body's compact JSON re-encoding was accepted too, so a body with different whitespace or an added duplicate key verified although ProofAge never signed those bytes. The `status` your handler sees could not be changed this way.

## 0.25.0 - 2026-12-30

### Added
- `privacy_mode`, `private_discard_media` and `private_skip_device_signals` on `WorkspaceInfo` and `Verification`: the workspace's privacy settings, and the ones a verification was created with. The two options are `null` in Protected mode. New type `PrivacyMode`.
- `private_data_deleted_at` on `Verification`: when Private mode finished deleting the photos, video and document data. It is `null` until then, and always `null` in Protected mode and when `private_discard_media` is `false`.

The fields are required in the types, as the API always sends them: add them where your tests build a `WorkspaceInfo` or a `Verification` by hand.

## 0.24.0 - 2026-12-29

Implements ProofAge SDK standard v2.

### Added
- `expected_details` on `verifications().create()` (the name and date of birth you expect, Identity (KYC) workspaces) and on `Verification` and `WebhookPayload` (how each value compares with the document).
- The reason codes `expected_details.name.mismatch`, `expected_details.date_of_birth.mismatch` and `expected_details.not_compared`.

### Changed
- `ReasonOutcome` has a third value, `review`, and `ReasonScope` has `expected_details`. Code that switches over either with an exhaustive `never` check stops compiling until it handles the new value.
- A live verification created with expected details can stay in `review`, with a `reason`.

## 0.23.0 - 2026-12-14

Implements ProofAge SDK standard v1.

### Added
- `reasonInfo()`, `REASON_CODES` and the `ReasonCode` type: every published reason code with its `outcome` and `scope`, generated from the API spec.
- `isFinal()`, `isApproved()`, `needsResubmission()` and `VERIFICATION_STATUSES`.
- An error class per kind: `BadRequestError` (400), `PaymentRequiredError` (402), `PermissionError` (403), `NotFoundError` (404), `ConflictError` (409), `RateLimitError` (429, with `retryAfter` in seconds), `ServerError` (5xx), `NetworkError`. All extend `ProofAgeError`, so existing `catch` blocks keep matching.
- `retryAfterCap` (seconds, default 60, `PROOFAGE_RETRY_AFTER_CAP`): the longest `Retry-After` a call waits out. In request-serving code or a job with a short timeout, lower it or catch `RateLimitError` and use its `retryAfter`.
- `verifyWebhook()` returns the event with `deliveryId`; `handleWebhook()` returns it as `delivery`, and `webhookHandler()` passes it to the callback as a second argument.
- `buildSignedWebhook()` builds a signed webhook request for tests.
- `verifications().listAll()` iterates over every page.

### Changed
- A request that fails below HTTP (DNS, refused or dropped connection, timeout) now throws `NetworkError` instead of the runtime's `TypeError: fetch failed` or `AbortError`. The original error is its `cause`; code that read `error.cause.code` reads `error.cause.cause.code`.
- `WebhookVerificationError` now extends `ProofAgeError`, so `catch (e) { if (e instanceof ProofAgeError) … }` also matches a rejected webhook. `code` (still an own, enumerable property) and `httpStatus` are unchanged; it also has `statusCode` and `errorData` now.
- `WebhookVerificationErrorCode` has a new member, `'INVALID_PAYLOAD'`: a `switch` over it that is exhaustive by type no longer compiles until it handles it.
- `HandleWebhookResult.delivery` is a new required field: an object literal or a mock typed as `HandleWebhookResult` needs it (`null` when the webhook did not verify or its body is not an object). The callback of `webhookHandler()` gets a second argument.
- Errors for 400, 402, 403, 404, 409, 429 and 5xx are no longer plain `ProofAgeError` instances: they are `BadRequestError`, `PaymentRequiredError`, `PermissionError`, `NotFoundError`, `ConflictError`, `RateLimitError` and `ServerError`, with their own `name` and constructor. A check on `error.name === 'ProofAgeError'` or `error.constructor === ProofAgeError`, and Sentry-style grouping by class name, change; `instanceof ProofAgeError` still matches all of them.
- The message of the SDK's own timeout is now `Request timed out after <timeout> ms` (a `NetworkError`), no longer the runtime's `This operation was aborted`.
- Whatever the awaited `fetch()` or the body read throws is a transport failure on every runtime (undici, Deno, Bun, Workers, zlib, a non-Error rejection): it is wrapped in `NetworkError` and retried under the usual rules. Only a `RangeError`, `SyntaxError`, `ReferenceError` or `EvalError` propagates as it is. What can fail on your input (a header value with a newline in `apiKey` or `userAgent`, a malformed `baseUrl`) is checked before the request goes out and throws as it is, once, without a retry.
- A read error in a media download stream (a connection reset mid-file, an abort) is a `NetworkError` (the stream still supports a BYOB reader where the runtime has byte streams) with the runtime's error as `cause`, from `downloadMedia()`'s stream and from `downloadMediaTo()`. Media downloads still never retry an HTTP status.
- `Retry-After` is read as whole seconds (digits only) or an HTTP-date; `-5`, `0x10`, `1.5` and the like count as absent. `verifyWebhookSignature()` refuses an `X-Timestamp` that is not all digits (`MISSING_TIMESTAMP`, as for any malformed timestamp); it used to read `1795049078abc` as a number.
- `handleWebhook()` returns `verified: true`, `delivery: null` and `error` starting `INVALID_PAYLOAD: …` for a signed body that is valid JSON but not an object; it used to return that value as `payload` with `error: null`.
- `webhookHandler()` answers 400 to a signed body that is valid JSON but not an object (`null`, `0`, `false`, `""`, an array, a string); it used to call the callback for some of them or answer 401.
- A webhook payload without `event` is now read as `status.updated` in the event `verifyWebhook()` and `handleWebhook()` return (`delivery.event`); the raw `payload.event` stays as sent. Dispatch on `event` first: `data.updated` is a document correction, not a decision.
- A 429 without `Retry-After` is now retried with backoff on every method, whatever its code, except `REAUTH_RATE_LIMITED`, which is thrown at once with `retryAfter` `null`.
- Ids are percent-encoded in the request path. An empty id, `.` and `..` throw a `TypeError` before anything is sent.
- `LIST_VERIFICATIONS_STATUSES` and `WEBHOOK_SUBSCRIPTION_STATUSES` are generated from the spec; their values are the same, their order may differ.
