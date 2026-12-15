/**
 * The console as an OIDC client of Zitadel: the authorization code flow
 * with PKCE, a confidential client (its secret only on the server), and the
 * end-session redirect. The ID token comes straight from the token endpoint
 * over TLS with client authentication, so its claims are checked (issuer,
 * audience, nonce, expiry) and its signature need not be (OIDC Core 3.1.3.7).
 */
import type { Fetch } from './zitadel';

export interface OidcClient {
  /** Zitadel's issuer URL, e.g. https://auth.example.com. */
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Where Zitadel sends the code: `<console origin>/auth/callback`. */
  readonly redirectUri: string;
}

/** What one sign-in attempt keeps until the callback. */
export interface Pending {
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
  /** Where to go after the sign-in, a path of the console. */
  readonly returnTo: string;
}

export interface Signed {
  readonly subject: string;
  readonly name: string;
  readonly loginName: string;
  readonly organization: { readonly id: string; readonly name: string };
  /** Project role keys from Zitadel's roles claim. */
  readonly roles: readonly string[];
  readonly idToken: string;
  readonly accessToken: string;
  readonly expiresAt: number;
}

export const SCOPES = [
  'openid',
  'profile',
  'email',
  'urn:zitadel:iam:user:resourceowner',
  'urn:zitadel:iam:org:projects:roles',
].join(' ');

export function randomToken(bytes: number = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

export async function authorizeUrl(client: OidcClient, pending: Pending, prompt?: 'create'): Promise<string> {
  const url = new URL('/oauth/v2/authorize', client.issuer);
  url.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    response_type: 'code',
    scope: SCOPES,
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: await challengeOf(pending.verifier),
    code_challenge_method: 'S256',
    ...(prompt === undefined ? {} : { prompt }),
  }).toString();
  return url.toString();
}

/** Exchanges the code; throws when Zitadel refuses or the ID token does not fit this sign-in. */
export async function exchangeCode(
  client: OidcClient,
  pending: Pending,
  code: string,
  fetcher: Fetch = fetch,
  now: number = Date.now(),
): Promise<Signed> {
  const response = await fetcher(new URL('/oauth/v2/token', client.issuer).toString(), {
    method: 'POST',
    headers: {
      authorization: `Basic ${btoa(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`)}`,
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: client.redirectUri,
      code_verifier: pending.verifier,
    }).toString(),
  });
  if (!response.ok) throw new Error(`token endpoint: ${response.status}`);
  const tokens = (await response.json()) as Record<string, unknown>;
  const idToken = typeof tokens.id_token === 'string' ? tokens.id_token : '';
  const accessToken = typeof tokens.access_token === 'string' ? tokens.access_token : '';
  const claims = jwtClaims(idToken);
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== client.issuer.replace(/\/$/, '')) throw new Error('ID token: wrong issuer');
  if (!audience.includes(client.clientId)) throw new Error('ID token: wrong audience');
  if (claims.nonce !== pending.nonce) throw new Error('ID token: wrong nonce');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 < now) throw new Error('ID token: expired');
  if (typeof claims.sub !== 'string' || accessToken === '') throw new Error('ID token: no subject or no access token');
  const expiresIn = typeof tokens.expires_in === 'number' ? tokens.expires_in : 3600;
  const roleClaim = claims['urn:zitadel:iam:org:project:roles'];
  return {
    subject: claims.sub,
    name: str(claims.name) || str(claims.preferred_username) || claims.sub,
    loginName: str(claims.preferred_username) || str(claims.email),
    organization: {
      id: str(claims['urn:zitadel:iam:user:resourceowner:id']),
      name: str(claims['urn:zitadel:iam:user:resourceowner:name']),
    },
    roles: ownRoles(roleClaim, str(claims['urn:zitadel:iam:user:resourceowner:id'])),
    idToken,
    accessToken,
    expiresAt: now + expiresIn * 1000,
  };
}

export function endSessionUrl(client: OidcClient, idToken: string, postLogoutRedirectUri: string): string {
  const url = new URL('/oidc/v1/end_session', client.issuer);
  url.search = new URLSearchParams({
    id_token_hint: idToken,
    client_id: client.clientId,
    post_logout_redirect_uri: postLogoutRedirectUri,
  }).toString();
  return url.toString();
}

function jwtClaims(token: string): Record<string, unknown> {
  const payload = token.split('.')[1];
  if (payload === undefined) throw new Error('ID token: malformed');
  const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
  const claims: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0))));
  if (typeof claims !== 'object' || claims === null) throw new Error('ID token: malformed');
  return claims as Record<string, unknown>;
}

/** Role keys granted in the person's own organization only: `{ role: { orgId: domain } }`. */
function ownRoles(claim: unknown, organizationId: string): string[] {
  if (typeof claim !== 'object' || claim === null || organizationId === '') return [];
  return Object.entries(claim as Record<string, unknown>)
    .filter(([, orgs]) => typeof orgs === 'object' && orgs !== null && organizationId in orgs)
    .map(([role]) => role);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
