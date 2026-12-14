/**
 * One scenario every runtime target runs against the packed @proofage/node, the way a customer
 * project loads it (npm package code, not the sources). Plain JavaScript on purpose: Node, Deno,
 * Bun, Wrangler and Next.js all run it as is. It uses nothing but the SDK and web APIs, so a
 * target that lacks something the SDK needs fails here, not in a customer's deploy.
 *
 * runStandInScenario() talks to runtimes/stand-in.mjs, which checks every signature with its
 * own implementation (node:crypto), not the SDK's. runLiveScenario() talks to the real API with
 * a test workspace's keys, for the deploys that CI cannot reproduce.
 */
import {
  AuthenticationError,
  buildSignedWebhook,
  generateHmacSignature,
  generateHmacSignatureForFiles,
  generateWebhookSignature,
  NetworkError,
  ProofAgeClient,
  ProofAgeError,
  SDK_VERSION,
  ValidationError,
  verifyWebhook,
  verifyWebhookSignature,
  webhookHandler,
  withQuery,
} from '@proofage/node';
import vectors from './vectors.mjs';

/** Runs `fn` as one named check; the report keeps going after a failure so it shows all of them. */
async function step(report, name, fn) {
  try {
    const detail = await fn();
    report.checks.push({ name, ok: true, ...(detail === undefined ? {} : { detail }) });
  } catch (error) {
    report.ok = false;
    report.checks.push({ name, ok: false, error: `${error?.name ?? 'Error'}: ${error?.message ?? String(error)}` });
  }
}

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function newReport(mode) {
  return { ok: true, mode, sdk: SDK_VERSION, runtime: runtimeLabel(), checks: [] };
}

/** The same detection the SDK puts in its User-Agent, repeated here so the report names the runtime. */
function runtimeLabel() {
  const g = globalThis;
  if (typeof g.Bun?.version === 'string') return `Bun ${g.Bun.version}`;
  if (typeof g.Deno?.version?.deno === 'string') return `Deno ${g.Deno.version.deno}`;
  if (typeof g.EdgeRuntime === 'string') return 'Vercel-Edge';
  if (g.navigator?.userAgent === 'Cloudflare-Workers') return 'Cloudflare-Workers';
  if (typeof g.process?.versions?.node === 'string') return `Node ${g.process.versions.node}`;
  return 'unknown';
}

function splitPath(path) {
  const [, version, ...rest] = path.split('/');
  return { version, endpoint: rest.join('/') };
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function endpointWithQuery(endpoint, query) {
  return query === undefined ? endpoint : withQuery(endpoint, Object.fromEntries(new URLSearchParams(query)));
}

/** The golden vectors the server's own middleware is tested with: the crypto runs on this runtime. */
async function checkVectors(report) {
  await step(report, 'HMAC vectors (JSON, multipart, timestamped, webhook)', () => {
    let count = 0;
    for (const v of vectors.json) {
      const { version, endpoint } = splitPath(v.path);
      check(generateHmacSignature(vectors.secret, v.method, version, endpointWithQuery(endpoint, v.query), v.body) === v.expected, `json vector "${v.name}"`);
      count++;
    }
    for (const v of vectors.multipart) {
      const { version, endpoint } = splitPath(v.path);
      const files = v.files.map((f) => base64ToBytes(f.content_base64));
      check(generateHmacSignatureForFiles(vectors.secret, v.method, version, endpoint, v.fields, files) === v.expected, `multipart vector "${v.name}"`);
      count++;
    }
    for (const v of vectors.timestamped) {
      const { version, endpoint } = splitPath(v.path);
      const signature =
        v.form === 'multipart'
          ? generateHmacSignatureForFiles(vectors.secret, v.method, version, endpoint, v.fields, v.files.map((f) => base64ToBytes(f.content_base64)), v.timestamp)
          : generateHmacSignature(vectors.secret, v.method, version, endpointWithQuery(endpoint, v.query), v.body, v.timestamp);
      check(signature === v.expected, `timestamped vector "${v.name}"`);
      count++;
    }
    for (const v of vectors.webhook) {
      // generateWebhookSignature takes an object; the vectors pin the raw string, so sign through
      // the verifier instead: it must accept the expected signature for that exact body.
      verifyWebhookSignature({
        rawBody: v.payload,
        signature: v.expected,
        timestamp: v.timestamp,
        authClient: 'pk_vector',
        apiKey: 'pk_vector',
        secretKey: vectors.secret,
        tolerance: Number.MAX_SAFE_INTEGER,
      });
      count++;
    }
    return `${count} vectors`;
  });
}

/** verifyWebhookSignature() and webhookHandler() on this runtime's Request/Response. */
async function checkWebhooks(report, apiKey, secretKey) {
  const delivery = { event: 'verification.updated', data: { id: '550e8400-e29b-41d4-a716-446655440000', status: 'approved' } };
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = generateWebhookSignature(delivery, secretKey, timestamp);
  const body = JSON.stringify(delivery);

  await step(report, 'verifyWebhookSignature accepts a signed body and throws on a tampered one', () => {
    verifyWebhookSignature({ rawBody: body, signature, timestamp, authClient: apiKey, apiKey, secretKey });
    let threw = false;
    try {
      verifyWebhookSignature({ rawBody: body.replace('approved', 'declined'), signature, timestamp, authClient: apiKey, apiKey, secretKey });
    } catch {
      threw = true;
    }
    check(threw, 'a tampered body was accepted');
  });

  await step(report, 'buildSignedWebhook makes a delivery verifyWebhook accepts, with its delivery id', () => {
    const built = buildSignedWebhook({
      payload: { verification_id: 'v-runtime', status: 'approved', reason: null, external_metadata: { note: 'Jürgen 🙂 a/b' } },
      secretKey,
      apiKey,
      deliveryId: 'delivery-runtime',
    });
    const delivery = verifyWebhook({ rawBody: built.body, headers: new Headers(built.headers), secretKey, apiKey });
    check(delivery.deliveryId === 'delivery-runtime', `delivery id was ${delivery.deliveryId}`);
    check(delivery.event === 'status.updated', `a payload without event read as ${delivery.event}`);
    check(delivery.verificationId === 'v-runtime', 'the verification id was lost');
  });

  await step(report, 'webhookHandler answers 200 to a signed delivery and 401 to a forged one', async () => {
    const received = [];
    const handler = webhookHandler((payload) => {
      received.push(payload);
    }, { apiKey, secretKey });
    const request = (sig) =>
      new Request('https://example.test/webhooks/proofage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Auth-Client': apiKey, 'X-HMAC-Signature': sig, 'X-Timestamp': String(timestamp) },
        body,
      });
    const accepted = await handler(request(signature));
    check(accepted.status === 200, `signed delivery answered ${accepted.status}`);
    const refused = await handler(request('0'.repeat(64)));
    check(refused.status === 401, `forged delivery answered ${refused.status}`);
    check(received.length === 1, `callback ran ${received.length} times`);
  });
}

/**
 * Against runtimes/stand-in.mjs. Every call must pass the stand-in's independent signature check,
 * or the SDK throws AuthenticationError and the step fails.
 */
export async function runStandInScenario({ baseUrl, apiKey, secretKey }) {
  const report = newReport('stand-in');
  const client = new ProofAgeClient({ apiKey, secretKey, baseUrl, retryAttempts: 1 });
  const file = new TextEncoder().encode('fake-jpeg-bytes ÿ\u0000 end');

  await checkVectors(report);
  await step(report, 'create (JSON body, Idempotency-Key, X-Timestamp)', async () => {
    const created = await client.verifications().create({ external_id: 'runtime-smoke', external_metadata: { name: 'Jürgen 🙂' } });
    check(created?.url?.startsWith('https://'), 'no url in the response');
    return created.id;
  });
  await step(report, 'keys and base URL from the environment (where the runtime has process.env)', async () => {
    const env = globalThis.process?.env;
    if (!env) {
      return 'skipped: no process.env here';
    }
    const saved = { key: env.PROOFAGE_API_KEY, secret: env.PROOFAGE_SECRET_KEY, base: env.PROOFAGE_BASE_URL };
    try {
      env.PROOFAGE_API_KEY = apiKey;
      env.PROOFAGE_SECRET_KEY = secretKey;
      env.PROOFAGE_BASE_URL = `${baseUrl}/v1`; // a trailing /v1 is accepted
      const workspace = await new ProofAgeClient({ retryAttempts: 1 }).workspace().get();
      check(workspace?.mode === 'test', `mode ${workspace?.mode}`);
    } finally {
      for (const [name, value] of [['PROOFAGE_API_KEY', saved.key], ['PROOFAGE_SECRET_KEY', saved.secret], ['PROOFAGE_BASE_URL', saved.base]]) {
        if (value === undefined) delete env[name];
        else env[name] = value;
      }
    }
  });
  await step(report, 'list (signed query string)', async () => {
    const page = await client.verifications().list({ status: ['approved', 'declined'], external_id: 'a b,c', limit: 5 });
    check(Array.isArray(page?.data), 'no data array');
  });
  await step(report, 'get', async () => {
    const verification = await client.verifications('550e8400-e29b-41d4-a716-446655440000').get();
    check(verification?.status === 'created', `status ${verification?.status}`);
  });
  await step(report, 'workspace', async () => {
    const workspace = await client.workspace().get();
    check(workspace?.mode === 'test', `mode ${workspace?.mode}`);
  });
  await step(report, 'uploadMedia (multipart, file hash in the signature)', async () => {
    await client.verifications('550e8400-e29b-41d4-a716-446655440000').uploadMedia({
      type: 'document',
      side: 'front',
      document: 'passport',
      file,
      filename: 'front.jpg',
      device_info: { platform: 'test', ua: 'runtime-smoke' },
    });
  });
  await step(report, 'downloadMedia (stream)', async () => {
    const stream = await client.verifications('550e8400-e29b-41d4-a716-446655440000').downloadMedia('media-1');
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    check(bytes.length === file.length && bytes.every((b, i) => b === file[i]), 'downloaded bytes differ');
  });
  await step(report, 'downloadMediaTo (a file where there is a file system, a ProofAgeError where there is none)', async () => {
    const path = `/tmp/proofage-runtime-smoke-${Math.random().toString(36).slice(2)}.bin`;
    try {
      await client.verifications('550e8400-e29b-41d4-a716-446655440000').downloadMediaTo('media-1', path);
    } catch (error) {
      check(error instanceof ProofAgeError && error.message.includes('downloadMediaTo()'), `threw ${error?.name}: ${error?.message}`);
      check(!/^(Node|Deno|Bun) /.test(report.runtime), `${report.runtime} has a file system but did not write: ${error.message}`);
      return 'no file system here: ProofAgeError';
    }
    const fsModule = 'node:fs/promises'; // a variable, so bundlers leave it alone here too
    const fs = await import(/* webpackIgnore: true */ fsModule);
    const written = new Uint8Array(await fs.readFile(path));
    await fs.unlink(path);
    check(written.length === file.length && written.every((b, i) => b === file[i]), 'the file on disk differs');
    return `written to ${path}`;
  });
  await step(report, 'a wrong secret is refused (AuthenticationError)', async () => {
    const wrong = new ProofAgeClient({ apiKey, secretKey: `${secretKey}-wrong`, baseUrl, retryAttempts: 1 });
    try {
      await wrong.workspace().get();
    } catch (error) {
      check(error instanceof AuthenticationError, `threw ${error?.name}`);
      return;
    }
    throw new Error('the stand-in accepted a wrong signature');
  });
  await step(report, 'a closed localhost port is a NetworkError that keeps the runtime error as its cause', async () => {
    const closed = new ProofAgeClient({ apiKey, secretKey, baseUrl: 'http://127.0.0.1:1', retryAttempts: 1, timeout: 5000 });
    try {
      await closed.workspace().get();
    } catch (error) {
      check(error instanceof NetworkError, `threw ${error?.name}: ${error?.message}`);
      check(error instanceof ProofAgeError, 'a NetworkError is not a ProofAgeError');
      check(error.cause !== undefined, 'the runtime error was not kept as the cause');
      return error.message;
    }
    throw new Error('a call to a closed port succeeded');
  });
  await checkWebhooks(report, apiKey, secretKey);

  return report;
}

/** A plain grey 240x240 JPEG: a real image with no face, so the API refuses it after the signature check. */
const NO_FACE_JPEG =
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjExLjEwMAD/2wBDAAgUFBcUFxsbGxsbGyAeICEhISAgICAhISEkJCQqKiokJCQhISQkKCgqKi4vLisrKisvLzIyMjw8OTlGRkhWVmf/xABLAAEAAAAAAAAAAAAAAAAAAAAAAQEBAAAAAAAAAAAAAAAAAAAAARABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAPAA8AMBIgACEQADEQD/2gAMAwEAAhEDEQA/AACIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/9k=';

/**
 * Against the real API with a TEST workspace's keys: what only a real deploy can show. Creates
 * test verifications (free, marked with `external_id` = runtime-smoke-<target>-<time>).
 *
 * With `finish`, the verification is finished with a test outcome, and ProofAge sends its
 * webhooks to the workspace's webhook URL and subscriptions: point them at the targets' /webhook
 * routes, which check each delivery with webhookHandler.
 */
export async function runLiveScenario({ apiKey, secretKey, baseUrl, target, finish = false }) {
  const report = newReport('live');
  const client = new ProofAgeClient({ apiKey, secretKey, ...(baseUrl ? { baseUrl } : {}) });
  let id;

  await checkVectors(report);
  await step(report, 'workspace (signed GET)', async () => {
    const workspace = await client.workspace().get();
    check(workspace?.mode === 'test', `refusing to run against a ${workspace?.mode} workspace`);
    return workspace.name;
  });
  if (report.ok) {
    await step(report, 'create a test verification', async () => {
      const created = await client.verifications().create({
        external_id: `runtime-smoke-${target}-${Date.now()}`,
        external_metadata: { runtime: report.runtime, note: 'Jürgen 🙂' },
      });
      id = created.id;
      return { id, url: created.url };
    });
  }
  if (id) {
    await step(report, 'get it back', async () => {
      const verification = await client.verifications(id).get();
      check(verification?.id === id, 'another verification came back');
      return verification.status;
    });
    await step(report, 'list with a signed query string', async () => {
      const page = await client.verifications().list({ external_id: `runtime-smoke-${target}-x y,z`, status: ['created', 'started'], limit: 1 });
      check(Array.isArray(page?.data), 'no data array');
    });
    await step(report, 'multipart upload passes the signature check (expects a refusal of the image itself)', async () => {
      const consent = await client.workspace().getConsent();
      await client.verifications(id).acceptConsent({ consent_version_id: consent.id, text_sha256: consent.text_sha256 });
      try {
        await client.verifications(id).uploadMedia({ type: 'selfie', file: base64ToBytes(NO_FACE_JPEG), filename: 'grey.jpg' });
        return 'accepted';
      } catch (error) {
        check(!(error instanceof AuthenticationError), `signature refused: ${error.message}`);
        check(error instanceof ValidationError || error.statusCode < 500, `unexpected ${error.statusCode}: ${error.message}`);
        return `${error.statusCode} ${error.code ?? error.message}`;
      }
    });
    if (finish) {
      await step(report, 'set a test outcome (ProofAge then sends the webhooks)', async () => {
        const verification = await client.verifications(id).setTestOutcome({ status: 'approved' });
        return verification?.status;
      });
    }
  }
  await checkWebhooks(report, apiKey, secretKey);

  return report;
}

/** The checks that need no network: crypto and webhooks. Next.js middleware runs these. */
export async function runOfflineScenario({ apiKey = 'pk_test_runtime_smoke', secretKey = 'sk_test_runtime_smoke' } = {}) {
  const report = newReport('offline');
  await checkVectors(report);
  await checkWebhooks(report, apiKey, secretKey);
  return report;
}
