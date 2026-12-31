import type { CaptchaChallenge } from "./types.js";

/** Every CommonJS entry bundles its own copy of these classes, so `instanceof`
 *  looks for a shared mark: an error from `/server` is one from the main entry. */
const KINDS = Symbol.for("@gateward/sdk/error-kinds");

function isKind(kind: string, value: unknown): boolean {
  const kinds = (value as { [KINDS]?: readonly string[] } | null | undefined)?.[KINDS];
  return Array.isArray(kinds) && kinds.includes(kind);
}

/** Any non-2xx response from the Core, or a transport failure. */
export class GatewardError extends Error {
  /** HTTP status, or 0 for a transport/network failure. */
  readonly status: number;
  /** Parsed response body, when the Core returned one. */
  readonly body: unknown;

  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.name = "GatewardError";
    this.status = status;
    this.body = body;
  }

  get [KINDS](): readonly string[] {
    return ["GatewardError"];
  }

  static [Symbol.hasInstance](value: unknown): boolean {
    return this === GatewardError
      ? isKind("GatewardError", value)
      : Function.prototype[Symbol.hasInstance].call(this, value);
  }

  /** Per-field messages when the Core rejected a form post (400 with
   *  `fields`), e.g. `{ email: "not a valid email address" }`. Undefined for
   *  any other error. */
  get fieldErrors(): Record<string, string> | undefined {
    const fields = (this.body as { fields?: unknown } | undefined)?.fields;
    return fields && typeof fields === "object"
      ? (fields as Record<string, string>)
      : undefined;
  }

  /** Names the error when others share its status, e.g. `wrong_password`: a 401
   *  that does not end the session. Needs Core 0.16.0. */
  get code(): string | undefined {
    const code = (this.body as { code?: unknown } | undefined)?.code;
    return typeof code === "string" ? code : undefined;
  }

  /** The password was right, but this app asks for a stronger one than the
   *  account has. A code is already in the owner's mailbox: finish with
   *  `resetPassword`. */
  get needsNewPassword(): boolean {
    const error = (this.body as { error?: unknown } | undefined)?.error;
    return this.status === 403 && error === "password_change_required";
  }

  get isRateLimited(): boolean {
    return this.status === 429;
  }
  get isUnauthorized(): boolean {
    return this.status === 401;
  }
  get isForbidden(): boolean {
    return this.status === 403;
  }
}

/** The password was right and the sign-in still owes a second factor. No
 *  session was stored. When `enrolled`, finish with `verifyMfa`; otherwise the
 *  app demands a factor the account lacks: `enrollMfa`, then `confirmMfa`. */
export class MfaRequiredError extends GatewardError {
  readonly enrolled: boolean;
  readonly #mfaToken: string;

  constructor(mfaToken: string, enrolled: boolean) {
    super("Gateward 403: mfa_required", 403, { error: "mfa_required", enrolled });
    this.name = "MfaRequiredError";
    this.enrolled = enrolled;
    this.#mfaToken = mfaToken;
  }

  override get [KINDS](): readonly string[] {
    return ["GatewardError", "MfaRequiredError"];
  }

  static override [Symbol.hasInstance](value: unknown): boolean {
    return this === MfaRequiredError
      ? isKind("MfaRequiredError", value)
      : Function.prototype[Symbol.hasInstance].call(this, value);
  }

  /** Good for 10 minutes. Keep it in memory, never in a URL. Private so error
   *  reporters that dump an error's fields don't send it. */
  get mfaToken(): string {
    return this.#mfaToken;
  }
}

/** The password was right, but the sign-in looks like someone else's, so a code
 *  went to the owner's mailbox. No session was stored: finish with
 *  `confirmLogin`. Only in apps that turned it on. */
export class EmailCodeRequiredError extends GatewardError {
  readonly #confirmToken: string;

  constructor(confirmToken: string) {
    super("Gateward 403: email_code_required", 403, { error: "email_code_required" });
    this.name = "EmailCodeRequiredError";
    this.#confirmToken = confirmToken;
  }

  override get [KINDS](): readonly string[] {
    return ["GatewardError", "EmailCodeRequiredError"];
  }

  static override [Symbol.hasInstance](value: unknown): boolean {
    return this === EmailCodeRequiredError
      ? isKind("EmailCodeRequiredError", value)
      : Function.prototype[Symbol.hasInstance].call(this, value);
  }

  /** Good for 10 minutes. Keep it in memory, never in a URL, like
   *  {@link MfaRequiredError.mfaToken}. */
  get confirmToken(): string {
    return this.#confirmToken;
  }
}

/** The app asks for a challenge here. With `onCaptcha` in the client's options
 *  this only surfaces when the new token is refused too. */
export class CaptchaRequiredError extends GatewardError {
  readonly captcha: CaptchaChallenge;

  constructor(captcha: CaptchaChallenge) {
    super("Gateward 403: captcha_required", 403, { error: "captcha_required", captcha });
    this.name = "CaptchaRequiredError";
    this.captcha = captcha;
  }

  override get [KINDS](): readonly string[] {
    return ["GatewardError", "CaptchaRequiredError"];
  }

  static override [Symbol.hasInstance](value: unknown): boolean {
    return this === CaptchaRequiredError
      ? isKind("CaptchaRequiredError", value)
      : Function.prototype[Symbol.hasInstance].call(this, value);
  }
}
