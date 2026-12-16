/** Why a files call was refused; each code maps to one HTTP status. */
export type FilesErrorCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | 'too_large'
  | 'type_not_allowed'
  | 'quota_exceeded'
  | 'conflict'
  | 'verification_failed';

export const STATUS: Readonly<Record<FilesErrorCode, number>> = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  invalid: 400,
  too_large: 413,
  type_not_allowed: 415,
  quota_exceeded: 413,
  conflict: 409,
  verification_failed: 422,
};

/** A refusal the endpoints pass on to the caller; any other error is a 500 without details. */
export class FilesError extends Error {
  constructor(
    readonly code: FilesErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'FilesError';
  }

  get status(): number {
    return STATUS[this.code];
  }
}
