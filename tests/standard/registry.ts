import { runErrorResponse, runErrorTransport } from './errors.js';
import { runPathSegment } from './path.js';
import { runWebhookSign, runWebhookVerify } from './webhook.js';
import { runRetrySequence } from './retry.js';
import { runHmacMultipart, runHmacRequest, runHmacTimestamped, runHmacWebhook } from './hmac.js';

export type Runner = (testCase: any, file: any) => void | Promise<void>;

/** The one dispatch table, from a fixture kind to its handler. */
export const RUNNERS: Record<string, Runner> = {
  'hmac.request': runHmacRequest,
  'hmac.multipart': runHmacMultipart,
  'hmac.timestamped': runHmacTimestamped,
  'hmac.webhook': runHmacWebhook,
  'error.response': runErrorResponse,
  'error.transport': runErrorTransport,
  'retry.sequence': runRetrySequence,
  'path.segment': runPathSegment,
  'webhook.verify': runWebhookVerify,
  'webhook.sign': runWebhookSign,
};

/**
 * Kinds this SDK names as skipped: a SHOULD feature it does not implement. Empty: the SDK has
 * the auto-pagination iterator, so `pagination.iterate` is run.
 */
export const SKIPPED_KINDS: ReadonlySet<string> = new Set();

/** Kinds whose runner a later task of the work adds; removed with the last of them. */
export const PENDING_KINDS: ReadonlySet<string> = new Set([
  'pagination.iterate',
]);

/** Runs one case. A kind with no handler is a failure, never a skip. */
export function runCase(testCase: { kind: string; name: string }, file: unknown): void | Promise<void> {
  if (!Object.hasOwn(RUNNERS, testCase.kind)) {
    throw new Error(`No runner for fixture kind "${testCase.kind}"`);
  }
  return RUNNERS[testCase.kind]!(testCase, file);
}
