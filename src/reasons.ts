import { REASONS } from './facts.generated.js';

export type ReasonCode = keyof typeof REASONS;
export type ReasonOutcome = (typeof REASONS)[ReasonCode]['outcome'];
export type ReasonScope = (typeof REASONS)[ReasonCode]['scope'];

/** A reason as the API sends it: a known code, or a string this SDK version does not know. */
export type Reason = ReasonCode | (string & {});

export interface ReasonInfo {
  code: ReasonCode;
  /** `declined` ends the verification; `resubmission` asks the person to try again; `review` waits for your team. */
  outcome: ReasonOutcome;
  scope: ReasonScope;
}

/** Every reason code this SDK version knows, in the order of the API spec. */
export const REASON_CODES = Object.keys(REASONS) as readonly ReasonCode[];

/**
 * What this SDK knows about a reason code, or null for a code it does not know (a newer API,
 * an empty string, null). Handle null, do not assert it away.
 */
export function reasonInfo(code: string | null | undefined): ReasonInfo | null {
  if (typeof code !== 'string' || !Object.hasOwn(REASONS, code)) {
    return null;
  }
  const known = code as ReasonCode;
  const { outcome, scope } = REASONS[known];
  return { code: known, outcome, scope };
}
