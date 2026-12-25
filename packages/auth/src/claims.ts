/** Who an ID token names, once every check of the code flow holds. */
import type { Members } from "./config.ts";
import { OidcError } from "./errors.ts";
import { isRecord, type Json, text } from "./json.ts";
import { digest, sameDigest } from "./token.ts";

/** The clocks of issuer and app may differ by this much. */
const SKEW_S = 60;
const MAX_ID = 255;
const MAX_NAME = 200;
/** Postgres takes no NUL, and none of the others belongs into a page or a log. */
const CONTROL = /\p{Cc}/u;
/** Zitadel: the organisation a user belongs to. */
const ORGANISATION = "urn:zitadel:iam:user:resourceowner:id";

export interface Identity {
  readonly userId: string;
  readonly name: string;
  readonly organisation?: string;
  readonly roles: readonly string[];
}

export interface Expected {
  readonly issuer: string;
  readonly clientId: string;
  readonly nonceDigest: string;
  readonly members?: Members | undefined;
  /** Epoch milliseconds. */
  readonly now: number;
}

/** What the authorize request asks for. The last four are Zitadel's and name the organisation and the project. */
export function scopesFor(members: Members | undefined): string {
  const scopes = ["openid", "profile"];
  if (members !== undefined) {
    scopes.push(
      `urn:zitadel:iam:org:id:${members.organisation}`,
      `urn:zitadel:iam:org:project:id:${members.project}:aud`,
      "urn:zitadel:iam:org:projects:roles",
      "urn:zitadel:iam:user:resourceowner",
    );
  }
  return scopes.join(" ");
}

/** The checks of OpenID Connect Core 3.1.3.7, then whether the user may come in. The signature was checked before. */
export function identityOf(claims: Json, expected: Expected): Identity {
  if (claims["iss"] !== expected.issuer) throw new OidcError("rejected", "issuer");
  checkAudience(claims, expected.clientId);
  const now = expected.now / 1000;
  const exp = seconds(claims["exp"]);
  if (exp === undefined || exp + SKEW_S <= now) throw new OidcError("rejected", "expired");
  const iat = seconds(claims["iat"]);
  if (iat === undefined || iat - SKEW_S > now) throw new OidcError("rejected", "issued-at");
  const nonce = text(claims, "nonce");
  if (nonce === undefined || !sameDigest(digest(nonce), expected.nonceDigest)) throw new OidcError("rejected", "nonce");
  const userId = text(claims, "sub");
  if (userId === undefined || userId.length > MAX_ID || CONTROL.test(userId)) throw new OidcError("rejected", "subject");
  const name = (text(claims, "name") ?? text(claims, "preferred_username") ?? userId).split(CONTROL).join("").slice(0, MAX_NAME);
  if (expected.members === undefined) return { userId, name, roles: [] };
  return { userId, name, organisation: expected.members.organisation, roles: rolesOf(claims, expected.members) };
}

/** For us, and made for us: with more than one audience, `azp` says which client asked. */
function checkAudience(claims: Json, clientId: string): void {
  const aud = claims["aud"];
  const audiences: readonly unknown[] = Array.isArray(aud) ? aud : [aud];
  if (!audiences.includes(clientId)) throw new OidcError("rejected", "audience");
  if ((audiences.length > 1 || claims["azp"] !== undefined) && claims["azp"] !== clientId) throw new OidcError("rejected", "authorized-party");
}

/**
 * The roles of a member. The scopes went through the browser, which can change
 * them, so the organisation is checked here: its own one, not only one that
 * granted a role. Zitadel's claim is `{"<role>": {"<organisation>": "<domain>"}}`.
 */
function rolesOf(claims: Json, { project, organisation }: Members): string[] {
  if (claims[ORGANISATION] !== organisation) throw new OidcError("rejected", "organisation");
  const granted = claims[`urn:zitadel:iam:org:project:${project}:roles`];
  const roles = isRecord(granted)
    ? Object.entries(granted).flatMap(([role, by]) => (isRecord(by) && Object.hasOwn(by, organisation) ? [role] : []))
    : [];
  if (roles.length === 0) throw new OidcError("rejected", "no-role");
  return roles;
}

const seconds = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined);
