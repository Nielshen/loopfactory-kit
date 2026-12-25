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

/** The SQLSTATE of a refused query, such as `23505` for a unique violation. By the name the client gives its error. */
export function sqlState(error: unknown): string | undefined {
  if (!(error instanceof Error) || error.name !== "PostgresError") return undefined;
  const { code } = error as { code?: unknown };
  return typeof code === "string" ? code : undefined;
}
