/** What a database can answer instead of rows. Without the client, so that an app without a database needs no package. */

/** The database gave no answer: not reached, cut off, or over the time limit. */
export class DatabaseUnavailable extends Error {
  override readonly name = "DatabaseUnavailable";
  /** Lost during the commit: the change may have been made. Otherwise it was not. */
  readonly outcomeUnknown: boolean;
  constructor(message: string, { outcomeUnknown = false, ...options }: ErrorOptions & { outcomeUnknown?: boolean } = {}) {
    super(message, options);
    this.outcomeUnknown = outcomeUnknown;
  }
}

/**
 * The SQLSTATE of a refused query, such as `23505` for a unique violation. By
 * the fields and not the name, which a minified bundle changes: the client
 * gives every error of the server a severity, and those of the system, whose
 * code may be as long (`EPIPE`), have none.
 */
export function sqlState(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("severity" in error)) return undefined;
  const { code } = error as { code?: unknown };
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}
