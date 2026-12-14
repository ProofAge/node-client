# Changelog

Releases before this file are in the git history.

## Unreleased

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
- `WebhookVerificationError` now extends `ProofAgeError`, so `catch (e) { if (e instanceof ProofAgeError) … }` also matches a rejected webhook. `code` and `httpStatus` are unchanged.
- A webhook payload without `event` is now read as `status.updated` in the event `verifyWebhook()` and `handleWebhook()` return (`delivery.event`); the raw `payload.event` stays as sent. Dispatch on `event` first: `data.updated` is a document correction, not a decision.
- A 429 without `Retry-After` is now retried with backoff on every method, whatever its code, except `REAUTH_RATE_LIMITED`, which is thrown at once with `retryAfter` `null`.
- `webhookHandler()` answers 400 to a signed body that is a JSON value but not an object (an array, a string); it used to call the callback.
- Ids are percent-encoded in the request path. An empty id, `.` and `..` throw a `TypeError` before anything is sent.
- `LIST_VERIFICATIONS_STATUSES` and `WEBHOOK_SUBSCRIPTION_STATUSES` are generated from the spec; their values are the same, their order may differ.
