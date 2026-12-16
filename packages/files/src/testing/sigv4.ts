import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** RFC 3986 encoding as SigV4 wants it. */
export function uriEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

const sha256Hex = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();

function signingKey(secret: string, date: string, region: string, service: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), service), 'aws4_request');
}

export type Verdict = { readonly ok: true; readonly accessKeyId: string } | { readonly ok: false; readonly code: string; readonly message: string };

interface Parts {
  readonly accessKeyId: string;
  readonly scope: string;
  readonly date: string;
  readonly region: string;
  readonly service: string;
  readonly amzDate: string;
  readonly signedHeaders: readonly string[];
  readonly signature: string;
  readonly payloadHash: string;
  /** Presigned: the URL's lifetime in seconds. */
  readonly expires?: number;
}

function parse(url: URL, headers: Headers): Parts | string {
  const q = url.searchParams;
  if (q.has('X-Amz-Signature')) {
    const credential = q.get('X-Amz-Credential') ?? '';
    const [accessKeyId = '', date = '', region = '', service = ''] = credential.split('/');
    return {
      accessKeyId,
      scope: credential.split('/').slice(1).join('/'),
      date,
      region,
      service,
      amzDate: q.get('X-Amz-Date') ?? '',
      signedHeaders: (q.get('X-Amz-SignedHeaders') ?? '').split(';'),
      signature: q.get('X-Amz-Signature') ?? '',
      payloadHash: q.get('X-Amz-Content-Sha256') ?? 'UNSIGNED-PAYLOAD',
      expires: Number(q.get('X-Amz-Expires') ?? 'NaN'),
    };
  }
  const auth = headers.get('authorization');
  if (auth === null) return 'no signature';
  const match = /^AWS4-HMAC-SHA256 Credential=([^,]+), ?SignedHeaders=([^,]+), ?Signature=([0-9a-f]+)$/.exec(auth);
  if (match === null) return 'malformed authorization header';
  const [, credential = '', signed = '', signature = ''] = match;
  const [accessKeyId = '', date = '', region = '', service = ''] = credential.split('/');
  return {
    accessKeyId,
    scope: credential.split('/').slice(1).join('/'),
    date,
    region,
    service,
    amzDate: headers.get('x-amz-date') ?? '',
    signedHeaders: signed.split(';'),
    signature,
    payloadHash: headers.get('x-amz-content-sha256') ?? '',
  };
}

const amzTime = (value: string) => Date.parse(value.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'));

/**
 * Verifies an AWS Signature Version 4, presigned (query) or in the
 * `Authorization` header, the way S3 does: the canonical request is rebuilt
 * from what actually arrived, so a header that differs from the signed one
 * (another Content-Length or Content-Type) fails like a forged signature.
 */
export function verifySigV4(
  input: { method: string; url: URL; headers: Headers; body: Uint8Array },
  secrets: Readonly<Record<string, string>>,
  now: number = Date.now(),
): Verdict {
  const parts = parse(input.url, input.headers);
  if (typeof parts === 'string') return { ok: false, code: 'AccessDenied', message: parts };
  const secret = secrets[parts.accessKeyId];
  if (secret === undefined) return { ok: false, code: 'InvalidAccessKeyId', message: 'unknown access key' };
  if (!parts.signedHeaders.includes('host')) return { ok: false, code: 'AccessDenied', message: 'host must be signed' };
  // Like AWS: every x-amz-* header must be signed (x-amz-acl, x-amz-copy-source, x-amz-meta-*, …).
  for (const [name] of input.headers) {
    const lower = name.toLowerCase();
    if (lower.startsWith('x-amz-') && !parts.signedHeaders.includes(lower)) {
      return { ok: false, code: 'AccessDenied', message: 'There were headers present in the request which were not signed' };
    }
  }
  const signedAt = amzTime(parts.amzDate);
  if (Number.isNaN(signedAt)) return { ok: false, code: 'AccessDenied', message: 'bad date' };
  if (parts.expires !== undefined) {
    if (!(parts.expires >= 1 && parts.expires <= 604_800)) return { ok: false, code: 'AuthorizationQueryParametersError', message: 'bad expiry' };
    if (now > signedAt + parts.expires * 1000) return { ok: false, code: 'AccessDenied', message: 'Request has expired' };
  } else if (Math.abs(now - signedAt) > 15 * 60_000) {
    return { ok: false, code: 'RequestTimeTooSkewed', message: 'clock skew' };
  }
  if (!/^(UNSIGNED-PAYLOAD|STREAMING-.*)$/.test(parts.payloadHash) && parts.payloadHash !== sha256Hex(input.body)) {
    return { ok: false, code: 'XAmzContentSHA256Mismatch', message: 'payload hash mismatch' };
  }
  const query = [...input.url.searchParams.entries()]
    .filter(([k]) => k !== 'X-Amz-Signature')
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonicalHeaders = parts.signedHeaders.map((name) => `${name}:${(input.headers.get(name) ?? '').trim().replace(/\s+/g, ' ')}\n`).join('');
  const canonical = [input.method, input.url.pathname, query, canonicalHeaders, parts.signedHeaders.join(';'), parts.payloadHash].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', parts.amzDate, parts.scope, sha256Hex(canonical)].join('\n');
  const expected = createHmac('sha256', signingKey(secret, parts.date, parts.region, parts.service)).update(toSign).digest();
  const given = Buffer.from(parts.signature, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, code: 'SignatureDoesNotMatch', message: 'The request signature we calculated does not match the signature you provided.' };
  }
  return { ok: true, accessKeyId: parts.accessKeyId };
}
