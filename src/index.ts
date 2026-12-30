export { ProofAgeClient } from './client.js';
export type { RequestOptions } from './client.js';
export {
  AuthenticationError,
  BadRequestError,
  ConflictError,
  NetworkError,
  NotFoundError,
  PaymentRequiredError,
  PermissionError,
  ProofAgeError,
  RateLimitError,
  ServerError,
  ValidationError,
  WebhookVerificationError,
} from './errors.js';
export type { ProofAgeErrorOptions, WebhookVerificationErrorCode } from './errors.js';
export {
  buildApiPath,
  buildQueryString,
  canonicalizeArrayForQuery,
  generateHmacSignature,
  generateHmacSignatureForFiles,
  phpHttpBuildQueryRfc3986,
  rawUrlEncode,
  serializeJsonBody,
  sha256Hex,
  toMultipartFields,
  withQuery,
} from './hmac.js';
export type { QueryValue } from './hmac.js';
export {
  buildSignedWebhook,
  DEFAULT_WEBHOOK_MAX_BODY_BYTES,
  generateWebhookSignature,
  handleWebhook,
  verifyWebhook,
  verifyWebhookSignature,
  webhookHandler,
} from './webhook.js';
export type {
  BuildSignedWebhookInput,
  HandleWebhookOptions,
  HandleWebhookResult,
  SignedWebhook,
  VerifyWebhookInput,
  VerifyWebhookSignatureInput,
  WebhookDelivery,
  WebhookHeaders,
} from './webhook.js';
export {
  BLOCK_FACE_REASON_CODES,
  ERASURE_REASON_CODES,
  LIST_VERIFICATIONS_STATUSES,
  TEST_VERIFICATION_OUTCOMES,
  WEBHOOK_SUBSCRIPTION_STATUSES,
} from './types.js';
export { REASON_CODES, reasonInfo } from './reasons.js';
export type { Reason, ReasonCode, ReasonInfo, ReasonOutcome, ReasonScope } from './reasons.js';
export { isApproved, isFinal, needsResubmission } from './statuses.js';
export { VERIFICATION_STATUSES } from './facts.generated.js';
export { SDK_VERSION } from './version.js';
export { VerificationResource } from './resources/verifications.js';
export { WebhookSubscriptionResource } from './resources/webhook-subscriptions.js';
export { WorkspaceResource } from './resources/workspace.js';
export type {
  AcceptConsentPayload,
  AcceptConsentResult,
  AgeEstimation,
  ApiErrorBody,
  ApiErrorData,
  BlockFacePayload,
  BlockFaceReasonCode,
  CameraPermissionState,
  ConsentDevice,
  ConsentInfo,
  CreatedVerification,
  ExpectedDetails,
  ExpectedDetailsField,
  ExpectedDetailsInput,
  ExpectedDetailsResult,
  CreateVerificationPayload,
  CreateWebhookSubscriptionPayload,
  DocumentSide,
  DocumentGender,
  DocumentResultType,
  DocumentType,
  DuplicateCheck,
  ErasePersonalDataPayload,
  Erasure,
  ErasureReasonCode,
  ListVerificationsParams,
  ListVerificationsStatus,
  CreateOptions,
  ManualModeration,
  MediaUploadType,
  ProofAgeConfig,
  Reauth,
  SetTestOutcomePayload,
  TestOutcomeDocument,
  TestVerificationOutcome,
  UploadMediaPayload,
  Verification,
  VerificationDocument,
  VerificationList,
  VerificationStatus,
  WebhookEvent,
  WebhookPayload,
  WebhookSubscription,
  WebhookSubscriptionList,
  WebhookSubscriptionStatus,
  PrivacyMode,
  WorkspaceInfo,
} from './types.js';
