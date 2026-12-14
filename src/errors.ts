import type { ApiErrorData } from './types.js';

export interface ProofAgeErrorOptions {
  responseBody?: string;
  errorData?: ApiErrorData;
  cause?: unknown;
}

export class ProofAgeError extends Error {
  readonly statusCode: number;

  readonly responseBody?: string;

  /**
   * The error detail, normalized across the API's error shapes: `{ error: {...} }` is
   * unwrapped, a flat `{ code, message, ...extra }` body is kept whole (so e.g.
   * `free_verifications_remaining` on a 402 is here), and a Laravel `{ message }` body
   * yields `{ message }`. Undefined when the body carried no JSON object.
   */
  readonly errorData: ApiErrorData | undefined;

  constructor(message: string, statusCode: number, options?: ProofAgeErrorOptions) {
    super(message, { cause: options?.cause });
    this.name = 'ProofAgeError';
    this.statusCode = statusCode;
    this.responseBody = options?.responseBody;
    this.errorData = options?.errorData;
  }

  /** The API's machine-readable error code (e.g. `INVALID_SIGNATURE`, `FACE_NOT_FOUND`), when it sent one. */
  get code(): string | undefined {
    const code = this.errorData?.code;
    return typeof code === 'string' ? code : undefined;
  }

  getErrorCode(): string | undefined {
    return this.code;
  }
}

/** A 400. */
export class BadRequestError extends ProofAgeError {
  constructor(message: string, statusCode: number, options?: ProofAgeErrorOptions) {
    super(message, statusCode, options);
    this.name = 'BadRequestError';
  }
}

/** A 401: a missing or wrong API key or signature, a timestamp out of range. */
export class AuthenticationError extends ProofAgeError {
  constructor(message: string, statusCode: number, options?: ProofAgeErrorOptions) {
    super(message, statusCode, options);
    this.name = 'AuthenticationError';
  }
}

/** A 402: the workspace needs a payment method or has no credit left. */
export class PaymentRequiredError extends ProofAgeError {
  constructor(message: string, statusCode: number, options?: ProofAgeErrorOptions) {
    super(message, statusCode, options);
    this.name = 'PaymentRequiredError';
  }
}

/** A 403. */
export class PermissionError extends ProofAgeError {
  constructor(message: string, statusCode: number, options?: ProofAgeErrorOptions) {
    super(message, statusCode, options);
    this.name = 'PermissionError';
  }
}

/** A 404. */
export class NotFoundError extends ProofAgeError {
  constructor(message: string, statusCode: number, options?: ProofAgeErrorOptions) {
    super(message, statusCode, options);
    this.name = 'NotFoundError';
  }
}

/** A 409: for example `IDEMPOTENCY_KEY_REUSED` or `VERIFICATION_PROCESSING`. */
export class ConflictError extends ProofAgeError {
  constructor(message: string, statusCode: number, options?: ProofAgeErrorOptions) {
    super(message, statusCode, options);
    this.name = 'ConflictError';
  }
}

/** A 422, with the API's field errors. */
export class ValidationError extends ProofAgeError {
  readonly validationErrors: Record<string, string[]>;

  constructor(
    message: string,
    statusCode: number,
    validationErrors: Record<string, string[]>,
    options?: ProofAgeErrorOptions,
  ) {
    super(message, statusCode, options);
    this.name = 'ValidationError';
    this.validationErrors = validationErrors;
  }

  getErrors(): Record<string, string[]> {
    return this.validationErrors;
  }
}

/** A 429. */
export class RateLimitError extends ProofAgeError {
  /**
   * The wait the API asked for in `Retry-After`, in whole seconds (rounded up), or null when it
   * sent none or one that does not parse. Always null for `REAUTH_RATE_LIMITED`, which clears
   * over 24 hours.
   */
  readonly retryAfter: number | null;

  constructor(message: string, statusCode: number, retryAfter: number | null, options?: ProofAgeErrorOptions) {
    super(message, statusCode, options);
    this.name = 'RateLimitError';
    this.retryAfter = retryAfter;
  }
}

/** A 5xx. */
export class ServerError extends ProofAgeError {
  constructor(message: string, statusCode: number, options?: ProofAgeErrorOptions) {
    super(message, statusCode, options);
    this.name = 'ServerError';
  }
}

/**
 * No HTTP response arrived: DNS failure, refused or dropped connection, the SDK's timeout. The
 * runtime's own error is `cause`. `statusCode` is 0.
 */
export class NetworkError extends ProofAgeError {
  constructor(message: string, options: { cause: unknown }) {
    super(message, 0, { cause: options.cause });
    this.name = 'NetworkError';
  }
}

export type WebhookVerificationErrorCode =
  | 'MISSING_SIGNATURE'
  | 'MISSING_TIMESTAMP'
  | 'MISSING_AUTH_CLIENT'
  | 'CONFIGURATION_ERROR'
  | 'INVALID_AUTH_CLIENT'
  | 'TIMESTAMP_TOO_OLD'
  | 'INVALID_SIGNATURE'
  | 'PAYLOAD_TOO_LARGE'
  | 'INVALID_PAYLOAD';

/** A webhook that failed verification. `httpStatus` is the status to answer ProofAge with. */
export class WebhookVerificationError extends ProofAgeError {
  readonly httpStatus: number;

  constructor(code: WebhookVerificationErrorCode, message: string, httpStatus = 401) {
    super(message, httpStatus, { errorData: { code, message } });
    this.name = 'WebhookVerificationError';
    this.httpStatus = httpStatus;
    // An own, enumerable property, as before this class extended ProofAgeError, so
    // JSON.stringify(error) and { ...error } keep `code`. It shadows the base class accessor.
    Object.defineProperty(this, 'code', { value: code, enumerable: true, writable: false, configurable: true });
  }

  /** Typing only: at run time the own property above answers first. */
  override get code(): WebhookVerificationErrorCode {
    return this.errorData?.code as WebhookVerificationErrorCode;
  }
}
