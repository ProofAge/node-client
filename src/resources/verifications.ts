import { toBytes } from '../crypto.js';
import { newIdempotencyKey } from '../hmac.js';
import { ProofAgeError } from '../errors.js';
import { pathSegment } from '../path.js';
import type { ProofAgeClient } from '../client.js';
import type {
  AcceptConsentPayload,
  AcceptConsentResult,
  AgeEstimation,
  BlockFacePayload,
  CreatedVerification,
  CreateOptions,
  CreateVerificationPayload,
  ErasePersonalDataPayload,
  ListVerificationsParams,
  SetTestOutcomePayload,
  UploadMediaPayload,
  Verification,
  VerificationDocument,
  VerificationList,
} from '../types.js';

/**
 * Loads a Node built-in only when it is called for. The specifier is a variable so that bundlers
 * (esbuild in Wrangler, webpack in Next.js) leave it alone: the package then builds for Cloudflare
 * Workers and Vercel's Edge runtime, where these modules do not exist.
 */
async function importNodeModule<T>(specifier: string): Promise<T> {
  try {
    return (await import(/* webpackIgnore: true */ /* @vite-ignore */ specifier)) as T;
  } catch (cause) {
    throw new ProofAgeError(
      `downloadMediaTo() could not load ${specifier}: this runtime has no file system (it works on Node, ` +
        'Deno and Bun), or the environment blocks dynamic import() (some test runners). ' +
        'Use downloadMedia() and handle the stream instead.',
      0,
      { cause },
    );
  }
}

export class VerificationResource {
  constructor(
    private readonly client: ProofAgeClient,
    private readonly verificationId?: string,
  ) {}

  /**
   * Create a verification. Sends an `Idempotency-Key` (a fresh UUID v4 unless `options.idempotencyKey`
   * is given), so the call is retried on a 5xx, a timeout or a dropped connection without creating
   * a second verification.
   */
  async create(data: CreateVerificationPayload, options: CreateOptions = {}): Promise<CreatedVerification | null> {
    const res = await this.client.makeRequest('POST', 'verifications', data as Record<string, unknown>, {}, {}, {
      idempotencyKey: options.idempotencyKey ?? newIdempotencyKey(),
    });
    return (await res.json()) as CreatedVerification | null;
  }

  /**
   * List the workspace's verifications, newest first, each in the shape `find()` returns.
   *
   * Filter by `status` (one, an array, or a comma-separated string) and `external_id`; page
   * with `limit` (1-100, default 20) and the previous page's `next_cursor`, which is null on
   * the last page. Send the same filters with the cursor.
   */
  async list(params: ListVerificationsParams = {}): Promise<VerificationList | null> {
    const { status, external_id, limit, cursor } = params;
    const res = await this.client.makeRequest('GET', 'verifications', {}, {}, {
      status: typeof status === 'string' || status === undefined ? status : status.join(','),
      external_id,
      limit,
      cursor,
    });
    return (await res.json()) as VerificationList | null;
  }

  /**
   * Every verification that matches `params`, newest first, one at a time: pages are fetched as
   * the loop asks for more, with the same filters and each page's `next_cursor`, until it is null.
   * Breaking out of the loop sends no further request. A `cursor` in `params` is where it starts.
   * A page that repeats a cursor already seen throws a `ProofAgeError`, so a faulty API cannot
   * make the loop run for ever; an error on any page reaches the caller.
   *
   * @example
   * for await (const verification of client.verifications().listAll({ status: 'approved' })) {
   *   console.log(verification.id);
   * }
   */
  async *listAll(params: ListVerificationsParams = {}): AsyncGenerator<Verification, void, undefined> {
    let cursor = params.cursor;
    const seen = new Set<string>(cursor === undefined ? [] : [cursor]);
    for (;;) {
      const page = await this.list({ ...params, cursor });
      if (page === null || page === undefined) {
        return;
      }
      yield* page.data ?? [];
      const next = page.next_cursor;
      if (next === null || next === undefined || next === '') {
        return;
      }
      if (seen.has(next) || next === cursor) {
        throw new ProofAgeError('The API returned the same next_cursor twice; stopped to avoid an endless loop', 0);
      }
      seen.add(next);
      cursor = next;
    }
  }

  async find(id: string): Promise<Verification | null> {
    const res = await this.client.makeRequest('GET', `verifications/${pathSegment(id, 'Verification ID')}`);
    return (await res.json()) as Verification | null;
  }

  async get(): Promise<Verification | null> {
    if (!this.verificationId) {
      throw new TypeError('Verification ID is required');
    }
    return this.find(this.verificationId);
  }

  async acceptConsent(data: AcceptConsentPayload): Promise<AcceptConsentResult | null> {
    if (!this.verificationId) {
      throw new TypeError('Verification ID is required');
    }
    const res = await this.client.makeRequest(
      'POST',
      `verifications/${pathSegment(this.verificationId, 'Verification ID')}/consent`,
      data as unknown as Record<string, unknown>,
    );
    return (await res.json()) as AcceptConsentResult | null;
  }

  /**
   * Upload one image (multipart). Consent must be accepted first. A document upload needs
   * `side` (`front` | `back`) and `document` (`id` | `driver_license` | `passport` |
   * `residence_permit`).
   *
   * The API answers 200 with an empty body, so this resolves to `null`. A rejected image
   * throws a `ValidationError` whose `code` says why (e.g. `FACE_NOT_FOUND`).
   *
   * Object-valued fields (`capture_resolution`, `device_info`, `liveness_telemetry`) are sent
   * as JSON strings; `null`/`undefined` fields are not sent.
   */
  async uploadMedia(data: UploadMediaPayload): Promise<null> {
    if (!this.verificationId) {
      throw new TypeError('Verification ID is required');
    }
    const { file, filename = 'upload.bin', ...fields } = data;
    let buffer: Uint8Array;
    try {
      if (typeof file === 'string') {
        throw new TypeError('a string');
      }
      buffer = toBytes(file);
    } catch {
      throw new TypeError(
        'uploadMedia() file must be a Uint8Array (a Node Buffer is one) or an ArrayBuffer; ' +
          'for a Blob or File, pass new Uint8Array(await file.arrayBuffer())',
      );
    }
    const res = await this.client.makeRequest(
      'POST',
      `verifications/${pathSegment(this.verificationId, 'Verification ID')}/media`,
      fields as Record<string, unknown>,
      { file: { buffer, filename } },
    );
    await res.json();
    return null;
  }

  /**
   * Submit the uploaded media for processing. The API answers 200 with an empty body, so this
   * resolves to `null`; missing media throws a `ValidationError` (`MISSING_REQUIRED_MEDIA`).
   */
  async submit(): Promise<null> {
    if (!this.verificationId) {
      throw new TypeError('Verification ID is required');
    }
    const res = await this.client.makeRequest('POST', `verifications/${pathSegment(this.verificationId, 'Verification ID')}/submit`, {});
    await res.json();
    return null;
  }

  async document(): Promise<VerificationDocument | null> {
    if (!this.verificationId) {
      throw new TypeError('Verification ID is required');
    }
    const res = await this.client.makeRequest('GET', `verifications/${pathSegment(this.verificationId, 'Verification ID')}/document`);
    return (await res.json()) as VerificationDocument | null;
  }

  /**
   * Download one media file belonging to the verification.
   *
   * Streams the bytes from the ProofAge API under the same API key and HMAC
   * signature as every other call. The media ID is `media[].id` from
   * document(); check that entry's `url` is not null first, because null means
   * the media has been purged or is past its retention window.
   *
   * Media that does not belong to this verification, or is no longer
   * available, answers 404 and throws.
   */
  async downloadMedia(mediaId: string): Promise<ReadableStream<Uint8Array>> {
    if (!this.verificationId) {
      throw new TypeError('Verification ID is required');
    }
    return this.client.makeStreamedRequest(
      'GET',
      `verifications/${pathSegment(this.verificationId, 'Verification ID')}/media/${pathSegment(mediaId, 'Media ID')}`,
    );
  }

  /**
   * Download one media file straight to disk, without holding it in memory.
   *
   * Returns the path written to.
   */
  async downloadMediaTo(mediaId: string, path: string): Promise<string> {
    const { createWriteStream } = await importNodeModule<typeof import('node:fs')>('node:fs');
    const { Readable } = await importNodeModule<typeof import('node:stream')>('node:stream');
    const { pipeline } = await importNodeModule<typeof import('node:stream/promises')>('node:stream/promises');
    const body = await this.downloadMedia(mediaId);

    await pipeline(Readable.fromWeb(body as never), createWriteStream(path));

    return path;
  }

  async estimation(): Promise<AgeEstimation | null> {
    if (!this.verificationId) {
      throw new TypeError('Verification ID is required');
    }
    const res = await this.client.makeRequest('GET', `verifications/${pathSegment(this.verificationId, 'Verification ID')}/estimation`);
    return (await res.json()) as AgeEstimation | null;
  }

  /**
   * Test workspaces only: finish the verification with `status` (`approved`, `declined`,
   * `review` or `resubmission_requested`) without a person going through the widget, so the
   * integration's handling of each outcome can be tested end to end. The decision webhooks are
   * sent as for a real decision. Resolves to the verification, as `get()` does.
   *
   * In a document check every outcome but `review` fills the document with made-up values; pass
   * `data.document` to choose some of them yourself.
   *
   * A live workspace throws a `ProofAgeError` with `code` `TEST_WORKSPACE_ONLY` (403); a
   * verification already in a final status throws a `ValidationError` with `code`
   * `INVALID_STATUS` (422). Never retried on a 5xx: the outcome may already be set.
   */
  async setTestOutcome(data: SetTestOutcomePayload): Promise<Verification | null> {
    if (!this.verificationId) {
      throw new TypeError('Verification ID is required');
    }
    const res = await this.client.makeRequest(
      'POST',
      `verifications/${pathSegment(this.verificationId, 'Verification ID')}/test-outcome`,
      data as unknown as Record<string, unknown>,
    );
    return (await res.json()) as Verification | null;
  }

  /**
   * Irreversibly erase the verification's personal data: images, recordings, document fields,
   * analysis results and device data. The status, reason, dates and the fact of the erasure stay;
   * the returned verification carries an `erasure` block, and `document()` then reads `null` fields
   * and media without a `url`. No webhook is sent. Resolves to the verification, as `get()` does.
   *
   * Only `approved`, `declined`, `abandoned`, `expired` and live `review` verifications can be erased: any other
   * status throws a `ValidationError` with `code` `VERIFICATION_NOT_FINAL` (422), and a missing or
   * unknown `reason_code`, or `other` without a `reason`, throws one with `VALIDATION_ERROR`.
   * Calling it again on an erased verification resolves to the verification again.
   *
   * A `ProofAgeError` with `statusCode` 409 means try again in about 3 seconds:
   * `VERIFICATION_PROCESSING` (the decision was made a moment ago and the pipeline is finishing) or
   * `ERASURE_IN_PROGRESS` (another erasure of it is running). The SDK does not retry it. 60 calls a
   * minute per workspace; a 429 is retried.
   */
  async erasePersonalData(data: ErasePersonalDataPayload): Promise<Verification | null> {
    if (!this.verificationId) {
      throw new TypeError('Verification ID is required');
    }
    const res = await this.client.makeRequest(
      'DELETE',
      `verifications/${pathSegment(this.verificationId, 'Verification ID')}/personal-data`,
      data as unknown as Record<string, unknown>,
    );
    return (await res.json()) as Verification | null;
  }

  /**
   * Block the verification face for future AML checks. The API responds 204 No Content.
   *
   * Pass `reason_code` whenever a person made the decision — it is what blocklist
   * reporting counts, and the ProofAge consoles require it. `reason` is optional
   * free-text detail beside it.
   */
  async blockFace(data: BlockFacePayload = {}): Promise<null> {
    if (!this.verificationId) {
      throw new TypeError('Verification ID is required');
    }
    const res = await this.client.makeRequest(
      'POST',
      `verifications/${pathSegment(this.verificationId, 'Verification ID')}/blocked-face`,
      data as Record<string, unknown>,
    );
    await res.json();
    return null;
  }
}
