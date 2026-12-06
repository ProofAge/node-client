// Compiles against the packed package's types the way an edge project would: no @types/node,
// no skipLibCheck. A Node-only type (Buffer, NodeJS.*) leaking into the .d.ts fails here.
import {
  AuthenticationError,
  ProofAgeClient,
  ValidationError,
  generateHmacSignature,
  verifyWebhookSignature,
  webhookHandler,
  type CreatedVerification,
  type UploadMediaPayload,
  type WebhookPayload,
} from '@proofage/node';

const client = new ProofAgeClient({ apiKey: 'pk_test_x', secretKey: 'sk_test_x' });

export async function create(): Promise<CreatedVerification | null> {
  return client.verifications().create({ external_id: 'user_1' });
}

export async function upload(id: string, bytes: Uint8Array, buffer: ArrayBuffer): Promise<void> {
  const fromBytes: UploadMediaPayload = { type: 'selfie', file: bytes };
  const fromArrayBuffer: UploadMediaPayload = { type: 'document', side: 'front', document: 'passport', file: buffer };
  await client.verifications(id).uploadMedia(fromBytes);
  await client.verifications(id).uploadMedia(fromArrayBuffer);
}

export async function download(id: string, mediaId: string): Promise<ReadableStream<Uint8Array>> {
  return client.verifications(id).downloadMedia(mediaId);
}

export const handler: (request: Request) => Promise<Response> = webhookHandler(async (payload: WebhookPayload) => {
  void payload.status;
});

export function verify(rawBody: string, headers: Headers): void {
  verifyWebhookSignature({
    rawBody,
    signature: headers.get('x-hmac-signature'),
    timestamp: headers.get('x-timestamp'),
    authClient: headers.get('x-auth-client'),
    apiKey: 'pk_test_x',
    secretKey: 'sk_test_x',
  });
}

export const signature: string = generateHmacSignature('sk', 'GET', 'v1', 'workspace', '');
export const isAuthError = (error: unknown): boolean => error instanceof AuthenticationError || error instanceof ValidationError;
