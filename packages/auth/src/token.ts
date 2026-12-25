/** Random values, their digests, and the comparison that leaks no time. */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** 256 random bits, base64url: state, nonce, PKCE verifier, cookie values. */
export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Has the form of `randomToken`; anything else never reaches the database. */
export function isToken(value: string | null | undefined): value is string {
  return typeof value === "string" && TOKEN.test(value);
}

/** SHA-256 in hex: the only form in which the database holds such a value. */
export function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function sameDigest(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === 32 && right.length === 32 && timingSafeEqual(left, right);
}

/** The S256 challenge of a PKCE verifier (RFC 7636). */
export function challengeOf(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}
