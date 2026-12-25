/**
 * The two things this package does with a JWT: sign the assertion that proves
 * the client, and check a token's signature. RS256 only, the one algorithm
 * every OpenID provider must offer; `none` and the HMAC family never verify.
 *
 * On `node:crypto` rather than on a JOSE library: with one algorithm and one
 * form, what is left is splitting at two dots and one call to `verify`.
 */
import { createPrivateKey, createPublicKey, type KeyObject, sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { isRecord, type Json, parseObject, text } from "./json.ts";
import { OidcError } from "./errors.ts";

const MAX_JWT = 16 * 1024;
const MIN_RSA_BITS = 2048;
const PART = /^[A-Za-z0-9_-]+$/;

export interface SigningKey {
  readonly keyId: string;
  readonly key: KeyObject;
}

/**
 * The client's key file: `{"keyId": "...", "key": "<RSA private key, PEM>"}`,
 * the file Zitadel hands out for an application. A `clientId` in it must be ours.
 */
export function readSigningKey(path: string, clientId: string): SigningKey {
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch {
    throw new Error("the client's key file cannot be read");
  }
  const file = parseObject(content);
  const keyId = file && text(file, "keyId");
  const pem = file && text(file, "key");
  if (file === undefined || keyId === undefined || pem === undefined) throw new Error("the client's key file needs keyId and key");
  if (file["clientId"] !== undefined && file["clientId"] !== clientId) throw new Error("the client's key file is for another client");
  let key: KeyObject;
  try {
    key = createPrivateKey(pem);
  } catch {
    // The parser's own message stays here: it is about a private key.
    throw new Error("the client's key file holds no usable private key");
  }
  if (!isStrongRsa(key)) throw new Error(`the client's key must be RSA with at least ${MIN_RSA_BITS} bits`);
  return { keyId, key };
}

export function signJwt({ keyId, key }: SigningKey, claims: Json): string {
  const body = [{ alg: "RS256", typ: "JWT", kid: keyId }, claims].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  return `${body}.${sign("sha256", Buffer.from(body, "ascii"), key).toString("base64url")}`;
}

/** The token's claims, if its signature holds under the key `keyOf` finds for its `kid`. */
export async function verifyJwt(jwt: string, keyOf: (kid: string) => Promise<KeyObject | undefined>): Promise<Json> {
  const [head = "", payload = "", signature = "", ...more] = jwt.length <= MAX_JWT ? jwt.split(".") : [];
  const header = decode(head);
  const claims = decode(payload);
  if (more.length > 0 || !PART.test(signature) || header === undefined || claims === undefined) throw new OidcError("rejected", "token-malformed");
  // `crit` names extensions the reader must know. This one knows none.
  if (header["alg"] !== "RS256" || Object.hasOwn(header, "crit")) throw new OidcError("rejected", "token-algorithm");
  const kid = text(header, "kid");
  const key = kid === undefined ? undefined : await keyOf(kid);
  if (key === undefined) throw new OidcError("rejected", "token-key");
  if (!verify("sha256", Buffer.from(`${head}.${payload}`, "ascii"), key, Buffer.from(signature, "base64url"))) {
    throw new OidcError("rejected", "token-signature");
  }
  return claims;
}

/** The RS256 keys of a published key set, by `kid`; the others are skipped. */
export function publicKeys(set: readonly unknown[]): Map<string, KeyObject> {
  const keys = new Map<string, KeyObject>();
  for (const jwk of set) {
    if (!isRecord(jwk) || jwk["kty"] !== "RSA") continue;
    if ((jwk["use"] ?? "sig") !== "sig" || (jwk["alg"] ?? "RS256") !== "RS256") continue;
    const kid = text(jwk, "kid");
    const n = text(jwk, "n");
    const e = text(jwk, "e");
    if (kid === undefined || n === undefined || e === undefined) continue;
    try {
      const key = createPublicKey({ key: { kty: "RSA", n, e }, format: "jwk" });
      if (isStrongRsa(key)) keys.set(kid, key);
    } catch {
      // Not a key.
    }
  }
  return keys;
}

const isStrongRsa = (key: KeyObject) => key.asymmetricKeyType === "rsa" && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= MIN_RSA_BITS;

const decode = (part: string) => (PART.test(part) ? parseObject(Buffer.from(part, "base64url").toString("utf8")) : undefined);
