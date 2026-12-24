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

  /** Per-field messages when the Core rejected a form post (400 with
   *  `fields`), e.g. `{ email: "not a valid email address" }`. Undefined for
   *  any other error. */
  get fieldErrors(): Record<string, string> | undefined {
    const fields = (this.body as { fields?: unknown } | undefined)?.fields;
    return fields && typeof fields === "object"
      ? (fields as Record<string, string>)
      : undefined;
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

  /** Good for 10 minutes. Keep it in memory, never in a URL. Private so error
   *  reporters that dump an error's fields don't send it. */
  get mfaToken(): string {
    return this.#mfaToken;
  }
}
