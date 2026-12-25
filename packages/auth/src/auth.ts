/**
 * The sign-in of an app with a server: three addresses, and the question who
 * asks. The browser gets one cookie that names a row in the app's database; the
 * issuer's tokens are read once and never stored.
 */
import { type Identity, identityOf } from "./claims.ts";
import { type AuthConfig, originOf } from "./config.ts";
import { AuthError, OidcError } from "./errors.ts";
import { BROWSER_COOKIE, cookie, hostOf, isFromOwnPage, isUnsafe, localPath, page, redirect, SESSION_COOKIE, setCookie } from "./http.ts";
import { readSigningKey, type SigningKey } from "./jwt.ts";
import { type Fetch, Provider } from "./provider.ts";
import { type SignIn, type SqlClient, Store } from "./store.ts";
import { digest, isToken, randomToken, sameDigest } from "./token.ts";

export const LOGIN_PATH = "/auth/login";
export const CALLBACK_PATH = "/auth/callback";
export const LOGOUT_PATH = "/auth/logout";

const BROWSER_MS = 10 * 60_000;
const MAX_CODE = 2048;

export interface Session {
  readonly user: { readonly id: string; readonly name: string };
  /** Set when the configuration names the members' organisation. */
  readonly organisation?: string;
  /** As of the sign-in: a role taken away since then is still in here. */
  readonly roles: readonly string[];
  /** How the user came. More ways will follow, so do not take it for granted. */
  readonly how: "cookie";
  readonly signedInAt: Date;
}

/** For the app's log and its history. Holds no token, no code and no key. */
export type AuthEvent =
  | { readonly type: "signed-in"; readonly userId: string }
  | { readonly type: "signed-out"; readonly userId: string }
  | { readonly type: "sign-in-failed"; readonly reason: string }
  /** The issuer could not be asked, so its own sign-in goes on. */
  | { readonly type: "issuer-sign-out-failed"; readonly reason: string }
  /** The client's key file is unusable at the moment; the last good key is used. */
  | { readonly type: "key-file-unusable"; readonly reason: string };

/** What a failed sign-in shows. `retry` is where the user tries again, if that can help. */
export interface Failure {
  readonly status: 400 | 403 | 503;
  readonly reason: string;
  readonly retry?: string;
}

export interface AuthOptions {
  readonly config: AuthConfig;
  readonly sql: SqlClient;
  readonly onEvent?: (event: AuthEvent) => void;
  /** The app's own page for a sign-in that failed, in its own words. */
  readonly failurePage?: (failure: Failure) => Response;
  readonly fetch?: Fetch;
  readonly now?: () => number;
}

export interface Auth {
  /** Answers `/auth/login`, `/auth/callback` and `/auth/logout`; nothing for any other path. */
  handle(request: Request): Promise<Response | undefined>;
  /** Who asks, or nothing. Throws `AuthError` when a foreign page may have sent the request with the user's cookie. */
  session(request: Request): Promise<Session | undefined>;
  /** The session, if it has one of the roles; throws `AuthError` otherwise. */
  requireRole(request: Request, ...roles: [string, ...string[]]): Promise<Session>;
  /** What `POST /auth/logout` does; refuses any request but one of the app's own page. */
  signOut(request: Request): Promise<Response>;
  /** Ends all sessions of a user; answers how many there were. */
  endSessionsOf(userId: string): Promise<number>;
}

export function createAuth(options: AuthOptions): Auth {
  return new CookieAuth(options);
}

class CookieAuth implements Auth {
  private readonly config: AuthConfig;
  private readonly store: Store;
  private readonly provider: Provider;
  private readonly now: () => number;
  private clientKey: SigningKey;

  constructor(private readonly options: AuthOptions) {
    this.config = options.config;
    this.now = options.now ?? Date.now;
    const { issuer, clientId, members, idleMs, absoluteMs } = options.config;
    const admission = digest(JSON.stringify([issuer, clientId, members?.project, members?.organisation]));
    this.store = new Store(options.sql, { idleMs, absoluteMs, admission });
    this.provider = new Provider(options.config, options.fetch ?? fetch, this.now);
    // An app without a usable key fails here, not at its first user.
    this.clientKey = readSigningKey(options.config.keyFile, options.config.clientId);
  }

  async handle(request: Request): Promise<Response | undefined> {
    const url = URL.parse(request.url);
    switch (url?.pathname) {
      case LOGIN_PATH:
        return request.method === "GET" ? this.orFailure(url, () => this.login(request, url)) : notAllowed("GET");
      case CALLBACK_PATH:
        return request.method === "GET" ? this.orFailure(url, () => this.callback(request, url)) : notAllowed("GET");
      case LOGOUT_PATH:
        return request.method === "POST" ? this.signOut(request) : notAllowed("POST");
      default:
        return undefined;
    }
  }

  async session(request: Request): Promise<Session | undefined> {
    const handle = cookie(request, SESSION_COOKIE);
    if (handle === undefined) return undefined;
    if (isUnsafe(request) && !isFromOwnPage(request, hostOf(request, this.config.hosts))) throw new AuthError("cross_site");
    const found = await this.store.find(digest(handle), this.now());
    if (found === undefined) return undefined;
    const { userId, name, ...rest } = found;
    return { user: { id: userId, name }, ...rest, how: "cookie" };
  }

  async requireRole(request: Request, ...roles: [string, ...string[]]): Promise<Session> {
    const session = await this.session(request);
    if (session === undefined) throw new AuthError("unauthenticated");
    if (!roles.some((role) => session.roles.includes(role))) throw new AuthError("forbidden");
    return session;
  }

  async signOut(request: Request): Promise<Response> {
    const host = hostOf(request, this.config.hosts);
    // Without a cookie too: the answer ends the sign-in at the issuer.
    if (host === undefined || !isFromOwnPage(request, host)) return new AuthError("cross_site").response();
    const handle = cookie(request, SESSION_COOKIE);
    const userId = handle === undefined ? undefined : await this.store.close(digest(handle));
    if (userId !== undefined) this.tell({ type: "signed-out", userId });
    // A page that moves on by itself, and no redirect: a browser holds the
    // redirect of a form against the `form-action` of the page it stood on.
    return page(200, "You are signed out of this app.", { href: await this.afterSignOut(`${originOf(host)}/`), text: "Continue", atOnce: true }, {
      "set-cookie": setCookie(SESSION_COOKIE, "", 0),
      "clear-site-data": CLEAR_SITE_DATA,
    });
  }

  endSessionsOf(userId: string): Promise<number> {
    return this.store.closeAllOf(userId);
  }

  private async login(request: Request, url: URL): Promise<Response> {
    const host = this.knownHost(request);
    const origin = originOf(host);
    // The same for all tabs, so a second one does not spoil the first.
    const browser = cookie(request, BROWSER_COOKIE) ?? randomToken();
    const [state, nonce, verifier] = [randomToken(), randomToken(), randomToken()];
    const otherAccount = url.searchParams.get("account") === "other";
    const to = await this.provider.authorizeUrl({ redirectUri: origin + CALLBACK_PATH, state, nonce, verifier, otherAccount });
    const returnTo = localPath(url.searchParams.get("return_to"), origin);
    await this.store.begin({ stateDigest: digest(state), browserDigest: digest(browser), nonceDigest: digest(nonce), verifier, host, returnTo }, this.now());
    return redirect(to, [setCookie(BROWSER_COOKIE, browser, BROWSER_MS)]);
  }

  private async callback(request: Request, url: URL): Promise<Response> {
    const host = this.knownHost(request);
    const signIn = await this.takeSignIn(request, url, host);
    const identity = await this.identify(url, signIn);
    // A new id at each sign-in, so nobody can prepare one and wait for it to become worth something.
    const handle = randomToken();
    const before = cookie(request, SESSION_COOKIE);
    await this.store.open(digest(handle), identity, before && digest(before), this.now());
    this.tell({ type: "signed-in", userId: identity.userId });
    return redirect(originOf(host) + signIn.returnTo, [setCookie(SESSION_COOKIE, handle, this.config.absoluteMs)]);
  }

  /** The sign-in this answer belongs to. It is gone afterwards, whatever comes of it. */
  private async takeSignIn(request: Request, url: URL, host: string): Promise<SignIn> {
    const state = only(url, "state");
    if (!isToken(state)) throw new OidcError("rejected", "state");
    const signIn = await this.store.take(digest(state), this.now());
    if (signIn === undefined) throw new OidcError("rejected", "state");
    const browser = cookie(request, BROWSER_COOKIE);
    if (browser === undefined || !sameDigest(digest(browser), signIn.browserDigest) || signIn.host !== host) throw new OidcError("rejected", "browser");
    return signIn;
  }

  private async identify(url: URL, signIn: SignIn): Promise<Identity> {
    // RFC 9207: an issuer may say who answers. If it does, it must be ours.
    if (url.searchParams.has("iss") && only(url, "iss") !== this.config.issuer) throw new OidcError("rejected", "issuer");
    if (url.searchParams.has("error")) throw new OidcError("rejected", "refused-by-issuer");
    const code = only(url, "code");
    if (code === undefined || code === "" || code.length > MAX_CODE) throw new OidcError("rejected", "code");
    const claims = await this.provider.redeem({
      code,
      redirectUri: originOf(signIn.host) + CALLBACK_PATH,
      verifier: signIn.verifier,
      key: this.currentKey(),
    });
    const { issuer, clientId, members } = this.config;
    return identityOf(claims, { issuer, clientId, members, nonceDigest: signIn.nonceDigest, now: this.now() });
  }

  /** The key as the file has it now. A file that is just being replaced does not stop a sign-in. */
  private currentKey(): SigningKey {
    try {
      this.clientKey = readSigningKey(this.config.keyFile, this.config.clientId);
    } catch (error) {
      this.tell({ type: "key-file-unusable", reason: error instanceof Error ? error.message : "unknown" });
    }
    return this.clientKey;
  }

  private knownHost(request: Request): string {
    const host = hostOf(request, this.config.hosts);
    if (host === undefined) throw new OidcError("rejected", "host");
    return host;
  }

  private async afterSignOut(home: string): Promise<string> {
    try {
      return (await this.provider.endSessionUrl(home)) ?? home;
    } catch (error) {
      if (!(error instanceof OidcError)) throw error;
      this.tell({ type: "issuer-sign-out-failed", reason: error.reason });
      return home;
    }
  }

  /** Errors of the sign-in become a page; those of the database are the app's. */
  private async orFailure(url: URL, step: () => Promise<Response>): Promise<Response> {
    try {
      return await step();
    } catch (error) {
      if (!(error instanceof OidcError)) throw error;
      this.tell({ type: "sign-in-failed", reason: error.reason });
      const response = (this.options.failurePage ?? failurePage)(failureOf(error, url));
      // Its address can hold a code: not for a cache, nor for the next page.
      response.headers.set("cache-control", "no-store");
      response.headers.set("referrer-policy", "no-referrer");
      return response;
    }
  }

  private tell(event: AuthEvent): void {
    this.options.onEvent?.(event);
  }
}

/**
 * What the browser drops at the sign-out: the answers it kept of this host. Not
 * `"cookies"`, which would take those of every app under the same domain, and not
 * `"storage"`: what the app itself keeps there may not have reached its server yet.
 */
const CLEAR_SITE_DATA = '"cache"';
const OTHER_ACCOUNT = `${LOGIN_PATH}?account=other`;
const NOT_A_MEMBER = new Set(["organisation", "no-role"]);

function failureOf({ kind, reason }: OidcError, url: URL): Failure {
  if (reason === "host") return { status: 400, reason };
  if (kind === "unavailable") return { status: 503, reason, retry: url.pathname === LOGIN_PATH ? url.pathname + url.search : LOGIN_PATH };
  // Else the issuer, where the user is still signed in, sends the same account again.
  if (NOT_A_MEMBER.has(reason)) return { status: 403, reason, retry: OTHER_ACCOUNT };
  return { status: 400, reason, retry: LOGIN_PATH };
}

const SENTENCES = {
  400: "The sign-in did not work. It may have taken too long, or been finished in another tab.",
  403: "Your account has no access to this app.",
  503: "Signing in is not possible at the moment.",
} as const;

function failurePage({ status, retry }: Failure): Response {
  return page(status, SENTENCES[status], retry === undefined ? undefined : { href: retry, text: "Sign in again" });
}

/** A parameter that stands there once. */
function only(url: URL, name: string): string | undefined {
  const values = url.searchParams.getAll(name);
  return values.length === 1 ? values[0] : undefined;
}

const notAllowed = (allow: string) => new Response(null, { status: 405, headers: { allow, "cache-control": "no-store" } });
