/**
 * An OpenID provider in this process: no socket, no page. It is as strict as a
 * real one about what the app sends (return address, PKCE, client assertion,
 * a code only once), and signs whatever ID token a test asks for.
 */
import { createHash, createPublicKey, generateKeyPairSync, type KeyObject, randomUUID, sign, verify } from "node:crypto";

export interface FakeIssuerOptions {
  readonly issuer?: string;
  readonly clientId?: string;
  /** The return addresses registered for the client. */
  readonly redirectUris: readonly string[];
  readonly now?: () => number;
}

export interface FakeUser {
  readonly sub: string;
  readonly name?: string;
  /** Further claims of the ID token, such as Zitadel's for organisation and roles. */
  readonly claims?: Readonly<Record<string, unknown>>;
}

/** An ID token before it is signed: change it here to make a bad one. */
export interface FakeToken {
  header: Record<string, unknown>;
  claims: Record<string, unknown>;
  /** The key it is signed with; `null` for no signature at all. */
  key: KeyObject | null;
  /** Makes the signature some other way. */
  sign?: (body: string) => string;
}

interface Grant {
  readonly user: FakeUser;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly nonce: string;
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const decode = (part = "") => JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
const newKey = () => generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
const oauthError = (error: string, status = 400) => Response.json({ error }, { status });

export class FakeIssuer {
  readonly issuer: string;
  readonly clientId: string;
  /** Changes every ID token before it is signed. */
  tamper: ((token: FakeToken) => void) | undefined;
  /** What the requests reached, as `POST /token`. */
  readonly calls: string[] = [];
  /** Answers instead of the provider, for a test of its failures. */
  intercept: ((url: URL) => Response | undefined) | undefined;
  private readonly redirectUris: readonly string[];
  private readonly now: () => number;
  private readonly grants = new Map<string, Grant>();
  private readonly assertions = new Set<string>();
  private readonly clientKeys = new Map<string, KeyObject>();
  private published: { kid: string; key: KeyObject }[] = [];

  constructor(options: FakeIssuerOptions) {
    this.issuer = options.issuer ?? "https://id.example.com";
    this.clientId = options.clientId ?? "client-1";
    this.redirectUris = options.redirectUris;
    this.now = options.now ?? Date.now;
    this.rotate();
  }

  /** Give this to the app as its `fetch`. */
  readonly fetch = async (address: string, init: RequestInit): Promise<Response> => {
    const url = new URL(address);
    this.calls.push(`${init.method ?? "GET"} ${url.pathname}`);
    if (url.origin !== new URL(this.issuer).origin) throw new Error(`no such host: ${url.host}`);
    const instead = this.intercept?.(url);
    if (instead !== undefined) return instead;
    switch (url.pathname) {
      case "/.well-known/openid-configuration":
        return Response.json({
          issuer: this.issuer,
          authorization_endpoint: `${this.issuer}/authorize`,
          token_endpoint: `${this.issuer}/token`,
          jwks_uri: `${this.issuer}/keys`,
          end_session_endpoint: `${this.issuer}/end`,
        });
      case "/keys":
        return Response.json({ keys: this.published.map(({ kid, key }) => ({ ...createPublicKey(key).export({ format: "jwk" }), kid, use: "sig", alg: "RS256" })) });
      case "/token":
        return this.redeem(new URLSearchParams(String(init.body)));
      default:
        return new Response(null, { status: 404 });
    }
  };

  /** A new key pair for the client: the content of its key file. Older ones stay good until `forgetClientKeys`. */
  newClientKey(): string {
    const key = newKey();
    const keyId = randomUUID();
    this.clientKeys.set(keyId, createPublicKey(key));
    return JSON.stringify({ type: "application", keyId, key: key.export({ type: "pkcs1", format: "pem" }), clientId: this.clientId });
  }

  forgetClientKeys(): void {
    this.clientKeys.clear();
  }

  /** Signs with a new key from now on and takes the old ones back. Answers the key used so far. */
  rotate(): { kid: string; key: KeyObject } | undefined {
    const before = this.published[0];
    this.published = [{ kid: randomUUID(), key: newKey() }];
    return before;
  }

  /** The user signs in at the authorize address; answers where the browser goes next. */
  signIn(authorizeUrl: string, user: FakeUser): string {
    const { back, state, query } = this.asked(authorizeUrl);
    const code = randomUUID();
    this.grants.set(code, { user, redirectUri: query("redirect_uri"), challenge: query("code_challenge"), nonce: query("nonce") });
    back.searchParams.set("code", code);
    back.searchParams.set("state", state);
    return back.href;
  }

  /** The user, or the provider, says no. */
  refuse(authorizeUrl: string, error = "access_denied"): string {
    const { back, state } = this.asked(authorizeUrl);
    back.searchParams.set("error", error);
    back.searchParams.set("state", state);
    return back.href;
  }

  private asked(authorizeUrl: string): { back: URL; state: string; query: (name: string) => string } {
    const url = new URL(authorizeUrl);
    const query = (name: string) => {
      const value = url.searchParams.get(name);
      if (value === null || value === "") throw new Error(`the authorize request has no ${name}`);
      return value;
    };
    if (`${url.origin}${url.pathname}` !== `${this.issuer}/authorize`) throw new Error("not the authorize address");
    if (query("client_id") !== this.clientId) throw new Error("another client");
    if (query("response_type") !== "code" || query("code_challenge_method") !== "S256") throw new Error("not a code flow with S256");
    if (!query("scope").split(" ").includes("openid")) throw new Error("not OpenID Connect");
    if (!this.redirectUris.includes(query("redirect_uri"))) throw new Error(`unregistered return address ${query("redirect_uri")}`);
    return { back: new URL(query("redirect_uri")), state: query("state"), query };
  }

  private redeem(form: URLSearchParams): Response {
    if (!this.isClient(form)) return oauthError("invalid_client", 401);
    const code = form.get("code") ?? "";
    const grant = this.grants.get(code);
    this.grants.delete(code);
    const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    if (grant === undefined || form.get("grant_type") !== "authorization_code" || form.get("redirect_uri") !== grant.redirectUri || challenge !== grant.challenge) {
      return oauthError("invalid_grant");
    }
    return Response.json({ access_token: "opaque", token_type: "Bearer", expires_in: 900, id_token: this.idToken(grant) });
  }

  private isClient(form: URLSearchParams): boolean {
    if (form.get("client_assertion_type") !== "urn:ietf:params:oauth:client-assertion-type:jwt-bearer") return false;
    const [head = "", payload = "", signature = ""] = (form.get("client_assertion") ?? "").split(".");
    if (head === "" || payload === "") return false;
    const key = this.clientKeys.get(String(decode(head)["kid"]));
    if (key === undefined || !verify("sha256", Buffer.from(`${head}.${payload}`), key, Buffer.from(signature, "base64url"))) return false;
    const claims = decode(payload);
    const id = String(claims["jti"]);
    if (this.assertions.has(id)) return false;
    this.assertions.add(id);
    const now = this.now() / 1000;
    const until = Number(claims["exp"]);
    return claims["iss"] === this.clientId && claims["sub"] === this.clientId && claims["aud"] === this.issuer && until > now && until < now + 3600;
  }

  private idToken({ user, nonce }: Grant): string {
    const signer = this.published[0];
    if (signer === undefined) throw new Error("no key");
    const iat = Math.floor(this.now() / 1000);
    const token: FakeToken = {
      header: { alg: "RS256", typ: "JWT", kid: signer.kid },
      claims: { iss: this.issuer, aud: [this.clientId], azp: this.clientId, sub: user.sub, name: user.name ?? user.sub, iat, exp: iat + 900, nonce, ...user.claims },
      key: signer.key,
    };
    this.tamper?.(token);
    const body = `${encode(token.header)}.${encode(token.claims)}`;
    if (token.sign !== undefined) return `${body}.${token.sign(body)}`;
    return `${body}.${token.key === null ? "" : sign("sha256", Buffer.from(body), token.key).toString("base64url")}`;
  }
}
