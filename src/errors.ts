// invaise #764: errors thrown by the SDK.

/** Base class of every error the SDK throws. */
export class InvaiseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** invAIse answered with an HTTP error status (4xx/5xx). */
export class InvaiseApiError extends InvaiseError {
  /** HTTP status, e.g. 400, 401, 404, 409, 429. */
  readonly status: number;
  /** The machine-readable code from the body (`error` / `code`), e.g. `not_on_sale`, `unauthorized`; null when the body had none. */
  readonly code: string | null;
  /** The parsed JSON body (or the raw text when it was not JSON). */
  readonly body: unknown;
  /** Seconds to wait before retrying, from `Retry-After` on a 429; null otherwise. */
  readonly retryAfter: number | null;

  constructor(status: number, body: unknown, retryAfter: number | null = null) {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const code = typeof b.code === 'string' ? b.code : typeof b.error === 'string' ? b.error : null;
    const message = typeof b.message === 'string' ? b.message
      : typeof b.error === 'string' ? b.error : `invAIse answered HTTP ${status}`;
    super(`${message} (HTTP ${status}${code && code !== message ? `, ${code}` : ''})`);
    this.status = status;
    this.code = code;
    this.body = body;
    this.retryAfter = retryAfter;
  }
}

/** 401: the credentials are missing, wrong, revoked or expired. */
export class InvaiseAuthenticationError extends InvaiseApiError {}

/** 429: too many requests; see `retryAfter`. */
export class InvaiseRateLimitError extends InvaiseApiError {}

/**
 * invAIse could not be reached (network error, timeout) or answered with a 5xx.
 * For licence checks: let the user in and log it, do not lock out a paying customer because of a hiccup.
 */
export class InvaiseConnectionError extends InvaiseError {
  readonly cause?: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.cause = cause;
  }
}

/** The SDK was used without the credentials a call needs (e.g. no licence key/secret). */
export class InvaiseConfigError extends InvaiseError {}

/** A webhook signature is missing, malformed, wrong or too old. */
export class InvaiseSignatureError extends InvaiseError {}
