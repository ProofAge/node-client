import { FINAL_STATUSES } from './facts.generated.js';

const FINAL: ReadonlySet<string> = new Set(FINAL_STATUSES);

/** True for a status the verification never leaves. False for an unknown status or null. */
export function isFinal(status: string | null | undefined): boolean {
  return typeof status === 'string' && FINAL.has(status);
}

export function isApproved(status: string | null | undefined): boolean {
  return status === 'approved';
}

export function needsResubmission(status: string | null | undefined): boolean {
  return status === 'resubmission_requested';
}
