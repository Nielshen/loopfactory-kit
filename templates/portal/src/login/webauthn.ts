/**
 * Passkeys in the browser: Zitadel sends WebAuthn options as JSON with
 * binary fields in base64url; the browser wants ArrayBuffers and returns
 * ArrayBuffers, which go back as base64url JSON.
 */
import type { WebAuthnJson } from './contract';

export interface WebAuthn {
  /** Signs in with a passkey; the assertion as JSON for Zitadel. */
  get(options: WebAuthnJson): Promise<unknown>;
  /** Creates a passkey; the attestation as JSON for Zitadel. */
  create(options: WebAuthnJson): Promise<unknown>;
}

export const browserWebAuthn: WebAuthn = {
  async get(options) {
    const credential = await navigator.credentials.get({ publicKey: requestOptions(options) });
    if (credential === null) throw new DOMException('no passkey', 'NotAllowedError');
    return assertionJson(credential as PublicKeyCredential);
  },
  async create(options) {
    const credential = await navigator.credentials.create({ publicKey: creationOptions(options) });
    if (credential === null) throw new DOMException('no passkey', 'NotAllowedError');
    return attestationJson(credential as PublicKeyCredential);
  },
};

type Json = Record<string, unknown>;

const unwrap = (options: WebAuthnJson): Json => {
  const inner = options.publicKey;
  return typeof inner === 'object' && inner !== null ? { ...(inner as Json) } : { ...options };
};

const withIds = (list: unknown): { type: 'public-key'; id: ArrayBuffer; transports?: AuthenticatorTransport[] }[] | undefined =>
  Array.isArray(list) ? list.map((item: Json) => ({ ...item, type: 'public-key', id: fromBase64url(String(item.id)) })) : undefined;

export function requestOptions(options: WebAuthnJson): PublicKeyCredentialRequestOptions {
  const o = unwrap(options);
  const allow = withIds(o.allowCredentials);
  return { ...o, challenge: fromBase64url(String(o.challenge)), ...(allow === undefined ? {} : { allowCredentials: allow }) } as PublicKeyCredentialRequestOptions;
}

export function creationOptions(options: WebAuthnJson): PublicKeyCredentialCreationOptions {
  const o = unwrap(options);
  const user = (o.user ?? {}) as Json;
  const exclude = withIds(o.excludeCredentials);
  return {
    ...o,
    challenge: fromBase64url(String(o.challenge)),
    user: { ...user, id: fromBase64url(String(user.id)) },
    ...(exclude === undefined ? {} : { excludeCredentials: exclude }),
  } as PublicKeyCredentialCreationOptions;
}

export function assertionJson(credential: PublicKeyCredential): Json {
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id,
    rawId: toBase64url(credential.rawId),
    type: credential.type,
    response: {
      authenticatorData: toBase64url(response.authenticatorData),
      clientDataJSON: toBase64url(response.clientDataJSON),
      signature: toBase64url(response.signature),
      userHandle: response.userHandle === null ? null : toBase64url(response.userHandle),
    },
  };
}

export function attestationJson(credential: PublicKeyCredential): Json {
  const response = credential.response as AuthenticatorAttestationResponse;
  return {
    id: credential.id,
    rawId: toBase64url(credential.rawId),
    type: credential.type,
    response: {
      attestationObject: toBase64url(response.attestationObject),
      clientDataJSON: toBase64url(response.clientDataJSON),
    },
  };
}

export function fromBase64url(value: string): ArrayBuffer {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '='));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export function toBase64url(buffer: ArrayBuffer): string {
  let binary = '';
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The person cancelled or the browser refused: not an error worth more than a hint. */
export function cancelled(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError');
}
