/**
 * The issuer, as its own discovery document describes it: where the browser
 * signs in and out, redeeming a code, and the keys its tokens are signed with.
 */
import type { KeyObject } from "node:crypto";
import { scopesFor } from "./claims.ts";
import { type AuthConfig, isSafeUrl } from "./config.ts";
import { OidcError } from "./errors.ts";
import { type Json, parseObject, text } from "./json.ts";
import { publicKeys, type SigningKey, signJwt, verifyJwt } from "./jwt.ts";
import { challengeOf, randomToken } from "./token.ts";

const TIMEOUT_MS = 5_000;
const MAX_BODY = 256 * 1024;
const METADATA_MS = 60 * 60_000;
/** A key the issuer took back is gone here after this long. */
const KEYS_MS = 10 * 60_000;
/** For keys we do not know we ask at most this often, whatever number of made-up `kid`s arrives. */
const UNKNOWN_KEY_MS = 60_000;
const ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

/** The part of `fetch` this package uses. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

interface Metadata {
  readonly authorize: string;
  readonly token: string;
  readonly keys: string;
  readonly endSession: string | undefined;
  readonly at: number;
}

export class Provider {
  #metadata: Metadata | undefined;
  #keys: { readonly byId: Map<string, KeyObject>; readonly at: number } | undefined;

  constructor(
    private readonly config: AuthConfig,
    private readonly fetch: Fetch,
    private readonly now: () => number,
  ) {}

  /** Where the browser signs in. */
  async authorizeUrl(request: { redirectUri: string; state: string; nonce: string; verifier: string; otherAccount: boolean }): Promise<string> {
    const { authorize } = await this.metadata();
    return withQuery(authorize, {
      client_id: this.config.clientId,
      response_type: "code",
      scope: scopesFor(this.config.members),
      redirect_uri: request.redirectUri,
      state: request.state,
      nonce: request.nonce,
      code_challenge: challengeOf(request.verifier),
      code_challenge_method: "S256",
      ...(request.otherAccount ? { prompt: "select_account" } : {}),
    });
  }

  /** Where the browser ends its sign-in at the issuer, if that has such a place. No ID token goes along. */
  async endSessionUrl(returnTo: string): Promise<string | undefined> {
    const { endSession } = await this.metadata();
    return endSession === undefined ? undefined : withQuery(endSession, { client_id: this.config.clientId, post_logout_redirect_uri: returnTo });
  }

  /** Redeems a code; answers the claims of the ID token, whose signature holds. The other tokens are dropped unread. */
  async redeem(request: { code: string; redirectUri: string; verifier: string; key: SigningKey }): Promise<Json> {
    const { token } = await this.metadata();
    const { status, body } = await this.json(token, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: request.code,
        redirect_uri: request.redirectUri,
        code_verifier: request.verifier,
        client_id: this.config.clientId,
        client_assertion_type: ASSERTION_TYPE,
        client_assertion: this.assertion(request.key),
      }).toString(),
    });
    if (status === 400 && body?.["error"] === "invalid_grant") throw new OidcError("rejected", "code");
    const idToken = body && text(body, "id_token");
    if (status !== 200 || idToken === undefined) throw new OidcError("unavailable", "token-answer");
    return verifyJwt(idToken, (kid) => this.key(kid));
  }

  /** Proves the client (`private_key_jwt`, RFC 7523): for this issuer, once, for a minute. */
  private assertion(key: SigningKey): string {
    const iat = Math.floor(this.now() / 1000);
    const { clientId, issuer } = this.config;
    return signJwt(key, { iss: clientId, sub: clientId, aud: issuer, iat, exp: iat + 60, jti: randomToken() });
  }

  private async metadata(): Promise<Metadata> {
    const now = this.now();
    if (this.#metadata !== undefined && now - this.#metadata.at < METADATA_MS) return this.#metadata;
    const { status, body } = await this.json(`${this.config.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`);
    if (status !== 200 || body === undefined) throw new OidcError("unavailable", "discovery");
    // The document speaks for the issuer only if it is the one we were given.
    if (body["issuer"] !== this.config.issuer) throw new OidcError("unavailable", "discovery-issuer");
    this.#metadata = {
      authorize: endpoint(body, "authorization_endpoint"),
      token: endpoint(body, "token_endpoint"),
      keys: endpoint(body, "jwks_uri"),
      endSession: body["end_session_endpoint"] === undefined ? undefined : endpoint(body, "end_session_endpoint"),
      at: now,
    };
    return this.#metadata;
  }

  private async key(kid: string): Promise<KeyObject | undefined> {
    const age = this.#keys === undefined ? Number.POSITIVE_INFINITY : this.now() - this.#keys.at;
    const known = age < KEYS_MS ? this.#keys?.byId.get(kid) : undefined;
    if (known !== undefined || age < UNKNOWN_KEY_MS) return known;
    const { status, body } = await this.json((await this.metadata()).keys);
    const set = body?.["keys"];
    if (status !== 200 || !Array.isArray(set)) throw new OidcError("unavailable", "keys");
    this.#keys = { byId: publicKeys(set), at: this.now() };
    return this.#keys.byId.get(kid);
  }

  private async json(url: string, init: RequestInit = { headers: { accept: "application/json" } }): Promise<{ status: number; body: Json | undefined }> {
    try {
      // A redirect would carry the code and the assertion to an address nobody named.
      const response = await this.fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
      return { status: response.status, body: parseObject(await limited(response)) };
    } catch {
      throw new OidcError("unavailable", "network");
    }
  }
}

function endpoint(metadata: Json, name: string): string {
  const url = text(metadata, name);
  if (url === undefined || !isSafeUrl(url)) throw new OidcError("unavailable", "discovery-endpoint");
  return url;
}

function withQuery(address: string, query: Readonly<Record<string, string>>): string {
  const url = new URL(address);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  return url.href;
}

/** The body as text, up to a limit. */
async function limited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY) throw new Error("the answer is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
