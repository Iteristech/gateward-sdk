// Browser + shared entry. Server-to-server helpers (API key, event
// ingestion) live in the `@gateward/sdk/server` subpath.
export { GatewardAuth, type GatewardAuthOptions } from "./auth/client.js";
// AuthSession is the reusable token-lifecycle base (auto-refresh, single-flight,
// 401 retry, logout, authedRequest). Extend it to build an admin/platform
// client outside this package without shipping admin surface to integrators.
export {
  AuthSession,
  type EnrollMfaOptions,
  type LogoutOptions,
  type SessionOptions,
} from "./core/session.js";
export type {
  AuthEvent,
  AuthStateChange,
  AuthStateListener,
} from "./core/events.js";
export {
  createAuthedFetch,
  type AuthedFetchOptions,
} from "./core/authed-fetch.js";
export {
  CaptchaRequiredError,
  EmailCodeRequiredError,
  GatewardError,
  MfaRequiredError,
} from "./core/errors.js";
export { turnstile, type OnCaptcha } from "./core/captcha.js";
export {
  MemoryStorage,
  createWebStorage,
  type TokenStorage,
  type TokenSet,
  type StorageChangeListener,
} from "./core/storage.js";
export {
  SESSION_MARKER_COOKIE,
  hasSessionMarker,
  withSessionMarker,
  type SessionMarkerOptions,
} from "./core/session-marker.js";
export { safeNext } from "./core/safe-next.js";
export {
  HttpClient,
  type RequestHooks,
  type RetryOptions,
} from "./core/http.js";
export { resolveDeviceId } from "./core/device.js";
export { resolveTimezone } from "./core/timezone.js";
export { decodeClaims } from "./jwt/decode.js";
export {
  JwtVerifier,
  type VerifyOptions,
  type VerifyTokenOptions,
} from "./jwt/verify.js";
export {
  checkPassword,
  EnvironmentMismatchError,
  type AppEnvironment,
} from "./core/app-config.js";
export type { JoinWaitlistOptions } from "./core/access.js";
export type { SubscribeOptions } from "./core/messaging.js";
export type { SubmitFormOptions } from "./core/forms.js";
export type {
  ListMembersQuery,
  MemberPage,
} from "./core/members.js";
export type {
  AppConfig,
  CaptchaChallenge,
  PasswordPolicy,
  GatewardClaims,
  GatewardUser,
  MfaEnrollment,
  MfaPolicy,
  MfaStatus,
  MembershipResponse,
  MembershipRole,
  TokenResponse,
  RegisterResponse,
  SessionSummary,
  EventRecord,
  ActorKind,
  Jwk,
  JwksResponse,
  FetchLike,
  ForgotPasswordResponse,
  ResendVerificationEmailResponse,
  RegistrationMode,
  AppMetrics,
  MyApp,
  MySubscription,
  PublicForm,
  FormField,
  FormFieldKind,
  CreatedInvitation,
  Invitation,
  WaitlistEntry,
  WaitlistStats,
  ReleasedEntry,
  QueuedNotification,
  NotificationRecord,
  NotificationTemplate,
  MailingList,
  Subscriber,
  SuppressionStatus,
  FormAction,
  FormDefinition,
  FormSubmission,
} from "./core/types.js";
