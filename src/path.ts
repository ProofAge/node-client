import { rawUrlEncode } from './hmac.js';

/**
 * One path parameter, ready to join into an endpoint: percent-encoded as UTF-8 (everything but
 * `A-Z a-z 0-9 - . _ ~`), so a slash in an id never makes a second segment and an id that is
 * already encoded is encoded again. An empty id, `.` and `..` are refused before anything is sent:
 * encoding cannot make a dot segment safe.
 */
export function pathSegment(value: string, name: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`${name} is required`);
  }
  if (value === '.' || value === '..') {
    throw new TypeError(`${name} must not be "." or ".."`);
  }
  try {
    return rawUrlEncode(value);
  } catch (cause) {
    throw new TypeError(`${name} is not valid text`, { cause });
  }
}
