import { ProofAgeError } from './errors.js';
import { SDK_VERSION } from './version.js';

/** Header naming the SDK (and any wrapper around it) that sent a request. Not part of the HMAC. */
export const SDK_HEADER = 'X-ProofAge-Sdk';

const OWN_TOKEN_NAME = 'node';

/**
 * One `<name>/<version>` token: printable ASCII, no spaces, exactly one slash. The same
 * shape every ProofAge SDK sends, so the API can split the header on single spaces.
 */
const TOKEN_PATTERN = /^[\x21-\x2E\x30-\x7E]+\/[\x21-\x2E\x30-\x7E]+$/;

/**
 * `X-ProofAge-Sdk` value: the wrapper tokens, outermost first, then this SDK's own
 * `node/<version>`. A wrapper token named `node` is dropped, so the SDK's own token can
 * never be replaced, repeated or shifted out of last place.
 */
export function buildSdkHeader(wrapperTokens: readonly string[] = []): string {
  const tokens: string[] = [];
  for (const token of wrapperTokens) {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
      throw new ProofAgeError(
        `Invalid sdkTokens entry ${JSON.stringify(token)}: expected "<name>/<version>" ` +
          'in printable ASCII with no spaces, e.g. "shopify-app/1.4.0"',
        0,
      );
    }
    if (token.slice(0, token.indexOf('/')).toLowerCase() !== OWN_TOKEN_NAME) {
      tokens.push(token);
    }
  }
  tokens.push(`${OWN_TOKEN_NAME}/${SDK_VERSION}`);
  return tokens.join(' ');
}

/**
 * The User-Agent to send: the caller's, checked here so a value fetch would refuse (a line
 * break, a non-ASCII shop name) fails once when the client is created instead of on every
 * request after its retries; or the default when none was given.
 */
export function resolveUserAgent(userAgent: string | undefined): string {
  if (userAgent === undefined || userAgent.trim() === '') {
    return defaultUserAgent();
  }
  if (!/^[\x20-\x7E]+$/.test(userAgent)) {
    throw new ProofAgeError(
      `Invalid userAgent ${JSON.stringify(userAgent)}: use printable ASCII only, with no line breaks`,
      0,
    );
  }
  return userAgent;
}

/**
 * The runtime the SDK runs on, as `<name> <version>` (`Node 24.11.0`, `Deno 2.1.4`, `Bun 1.3.2`,
 * `Supabase-Edge 1.79.1`, `Cloudflare-Workers`, `Vercel-Edge`), or undefined when it cannot tell. Deno and Bun also
 * define a Node-compatible `process.version`, so they are checked first.
 */
export function detectRuntime(): string | undefined {
  try {
    return readRuntime();
  } catch {
    return undefined; // a throwing getter on some global must not break the client
  }
}

/** A version as a User-Agent can carry it: letters, digits, `.`, `+`, `-` and `_` only. */
function cleanVersion(version: string): string {
  return version.replace(/[^\w.+-]/g, '').slice(0, 32);
}

function readRuntime(): string | undefined {
  const g = globalThis as {
    Bun?: { version?: unknown };
    Deno?: { version?: { deno?: unknown } };
    EdgeRuntime?: unknown;
    navigator?: { userAgent?: unknown };
    process?: { version?: unknown; versions?: { node?: unknown } };
  };
  if (typeof g.Bun?.version === 'string') {
    return `Bun ${cleanVersion(g.Bun.version)}`.trim();
  }
  if (typeof g.Deno?.version?.deno === 'string') {
    // Supabase Edge Runtime reports "supabase-edge-runtime-1.79.1 (compatible with Deno v2.1.4)".
    const deno = g.Deno.version.deno;
    const supabase = /supabase-edge-runtime-(\d[\w.+-]*)/i.exec(deno);
    if (supabase) {
      return `Supabase-Edge ${cleanVersion(supabase[1]!)}`;
    }
    return `Deno ${cleanVersion(deno)}`.trim();
  }
  if (typeof g.EdgeRuntime === 'string') {
    return 'Vercel-Edge';
  }
  if (g.navigator?.userAgent === 'Cloudflare-Workers') {
    return 'Cloudflare-Workers';
  }
  const node = g.process?.versions?.node ?? (typeof g.process?.version === 'string' ? g.process.version.replace(/^v/, '') : undefined);
  return typeof node === 'string' && cleanVersion(node) !== '' ? `Node ${cleanVersion(node)}` : undefined;
}

/**
 * `ProofAge-Node/<version> (<runtime> <runtime version>)`, e.g. `(Node 24.11.0)` or
 * `(Deno 2.1.4)`, or just `ProofAge-Node/<version>` where the runtime cannot be told.
 */
export function defaultUserAgent(): string {
  const runtime = detectRuntime();
  return runtime ? `ProofAge-Node/${SDK_VERSION} (${runtime})` : `ProofAge-Node/${SDK_VERSION}`;
}
