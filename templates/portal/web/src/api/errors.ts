/**
 * What a failed request reports. The UI shows `de.errors[code]` from
 * `text/de.ts`, one sentence per code; `message` is for logs and support.
 */
import type { ErrorCode } from '@/api/gen';
import { decode, errorEnvelope } from '@/api/guards';
import { retryAfterMs } from '@/common/retry';

/**
 * The component's closed list, and the client's own three: no answer at
 * all (`network`), an answer that is not the route's type (`malformed`),
 * and a request its caller aborted (`aborted`). The client's own time-out
 * reports `timeout`.
 */
export type ApiErrorCode = ErrorCode | 'network' | 'malformed' | 'aborted';

export interface ApiError {
  readonly code: ApiErrorCode;
  /** For logs and support, never shown: the server's message or the client's own. */
  readonly message: string;
  /** The `Lf-Request-Id` to copy, when the component answered. */
  readonly requestId: string | null;
  /** For `invalid`: a message per field path. */
  readonly fields: Readonly<Record<string, string>>;
  /** From `Retry-After`, on `429` and `503`. */
  readonly retryAfterMs: number | null;
}

/** The code for a status whose body is not the error envelope (a proxy's page, say). */
const BY_STATUS = new Map<number, ErrorCode>([
  [400, 'invalid'],
  [401, 'unauthenticated'],
  [403, 'forbidden'],
  [404, 'not-found'],
  [408, 'timeout'],
  [409, 'conflict'],
  [410, 'gone'],
  [422, 'invalid'],
  [429, 'rate-limited'],
  [502, 'unavailable'],
  [503, 'unavailable'],
  [504, 'timeout'],
]);

export function codeOfStatus(status: number): ErrorCode {
  return BY_STATUS.get(status) ?? (status >= 500 ? 'internal' : 'invalid');
}

/** An error the client found itself, without an answer to read. */
export function clientError(code: ApiErrorCode, message: string): ApiError {
  return { code, message, requestId: null, fields: {}, retryAfterMs: null };
}

/** The error of an answer: its envelope when it has one, else its status. */
export function answerError(status: number, body: unknown, headers: Headers, now: number): ApiError {
  const retry = retryAfterMs(headers.get('retry-after'), now);
  const envelope = decode(errorEnvelope, body);
  if (envelope.ok) {
    const { code, message, fields, requestId } = envelope.value.error;
    return { code, message, requestId, fields: fields ?? {}, retryAfterMs: retry };
  }
  return {
    code: codeOfStatus(status),
    message: `HTTP ${status}`,
    requestId: headers.get('lf-request-id'),
    fields: {},
    retryAfterMs: retry,
  };
}
