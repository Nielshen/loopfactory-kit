/**
 * Why a sign-in failed, as a word from the code: never text of the issuer or
 * of the browser. `rejected`: a check refused it. `unavailable`: the issuer
 * did not answer, or not as an OpenID provider does.
 */
export class OidcError extends Error {
  override readonly name = "OidcError";
  constructor(
    readonly kind: "rejected" | "unavailable",
    readonly reason: string,
  ) {
    super(reason);
  }
}

const STATUS = { unauthenticated: 401, forbidden: 403, cross_site: 403, busy: 503 } as const;

/** The request is refused; `busy`: for now, since too many sign-ins with a password wait already. `response()` is an answer for programs; an app with errors of its own takes `status` and `code`. */
export class AuthError extends Error {
  override readonly name = "AuthError";
  readonly status: 401 | 403 | 503;
  constructor(readonly code: keyof typeof STATUS) {
    super(code);
    this.status = STATUS[code];
  }

  response(): Response {
    return Response.json({ error: this.code }, { status: this.status, headers: { "cache-control": "no-store" } });
  }
}
