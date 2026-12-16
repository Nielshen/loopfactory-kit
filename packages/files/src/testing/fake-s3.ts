import { createHash } from 'node:crypto';
import { MIN_PART_BYTES } from '../client.ts';
import type { S3Settings } from '../config.ts';
import { verifySigV4 } from './sigv4.ts';

/**
 * A small S3-compatible server in the test process, path-style only: enough
 * of S3 for this module (put, get, head, delete, list, multipart) with real
 * SigV4 checks (presigned and header), expiry, S3's part rules and CORS. It
 * is a test double, not a store: everything lives in memory.
 */
export interface FakeS3 {
  readonly endpoint: string;
  /** Settings for `s3ObjectStore` that point at this server. */
  readonly settings: S3Settings;
  readonly objects: Map<string, StoredObject>;
  readonly uploads: Map<string, MultipartUpload>;
  /** Every request that reached it, for assertions. */
  readonly log: { method: string; path: string; status: number }[];
  stop(): Promise<void>;
}

export interface StoredObject {
  readonly body: Uint8Array<ArrayBuffer>;
  readonly type: string;
  readonly etag: string;
}

export interface MultipartUpload {
  readonly key: string;
  readonly type: string;
  readonly parts: Map<number, { body: Uint8Array<ArrayBuffer>; etag: string }>;
}

export interface FakeS3Options {
  readonly bucket?: string;
  readonly region?: string;
  readonly accessKeyId?: string;
  readonly secretAccessKey?: string;
  /** Origins allowed by CORS; `[]` turns CORS off. Default `['*']`. */
  readonly corsOrigins?: readonly string[];
  /** The clock the expiry check uses. */
  readonly now?: () => number;
  /** S3's smallest part except the last; lower it only to test that rule. */
  readonly minPartBytes?: number;
}

const md5 = (data: Uint8Array) => createHash('md5').update(data).digest();
const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function concat(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export function startFakeS3(options: FakeS3Options = {}): FakeS3 {
  const bucket = options.bucket ?? 'test-bucket';
  const region = options.region ?? 'test-region';
  const accessKeyId = options.accessKeyId ?? 'test-access-key';
  const secretAccessKey = options.secretAccessKey ?? 'test-secret-key';
  const corsOrigins = options.corsOrigins ?? ['*'];
  const now = options.now ?? Date.now;
  const minPart = options.minPartBytes ?? MIN_PART_BYTES;
  const objects = new Map<string, StoredObject>();
  const uploads = new Map<string, MultipartUpload>();
  const log: FakeS3['log'] = [];
  let nextUpload = 1;

  const cors = (request: Request): Record<string, string> => {
    const origin = request.headers.get('origin');
    if (origin === null || corsOrigins.length === 0) return {};
    if (!corsOrigins.includes('*') && !corsOrigins.includes(origin)) return {};
    return { 'access-control-allow-origin': corsOrigins.includes('*') ? '*' : origin, 'access-control-expose-headers': 'ETag', vary: 'Origin' };
  };

  function xml(request: Request, status: number, body: string, extra: Record<string, string> = {}): Response {
    return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${body}`, { status, headers: { 'content-type': 'application/xml', ...cors(request), ...extra } });
  }
  const error = (request: Request, status: number, code: string, message: string) =>
    xml(request, status, `<Error><Code>${code}</Code><Message>${xmlEscape(message)}</Message></Error>`);
  const empty = (request: Request, status: number, headers: Record<string, string> = {}) => new Response(null, { status, headers: { ...cors(request), ...headers } });

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      const origin = request.headers.get('origin');
      if (origin === null || Object.keys(cors(request)).length === 0) return new Response(null, { status: 403 });
      return empty(request, 200, {
        'access-control-allow-methods': 'GET, PUT, POST, DELETE, HEAD',
        'access-control-allow-headers': request.headers.get('access-control-request-headers') ?? '',
        'access-control-max-age': '600',
      });
    }
    const body = new Uint8Array(await request.arrayBuffer());
    const verdict = verifySigV4({ method: request.method, url, headers: request.headers, body }, { [accessKeyId]: secretAccessKey }, now());
    if (!verdict.ok) return error(request, 403, verdict.code, verdict.message);
    const [, bucketName, ...rest] = url.pathname.split('/');
    if (bucketName !== bucket) return error(request, 404, 'NoSuchBucket', 'no such bucket');
    const key = rest.map(decodeURIComponent).join('/');
    const q = url.searchParams;
    const method = request.method;

    if (key === '') {
      if (method === 'GET' && q.get('list-type') === '2') {
        const prefix = q.get('prefix') ?? '';
        const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
        const contents = keys.map((k) => `<Contents><Key>${xmlEscape(k)}</Key><Size>${objects.get(k)?.body.length ?? 0}</Size></Contents>`).join('');
        return xml(request, 200, `<ListBucketResult><Name>${bucket}</Name><Prefix>${xmlEscape(prefix)}</Prefix><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
      }
      if (method === 'GET' && q.has('uploads')) {
        const prefix = q.get('prefix') ?? '';
        const list = [...uploads.entries()].filter(([, u]) => u.key.startsWith(prefix));
        const items = list.map(([id, u]) => `<Upload><Key>${xmlEscape(u.key)}</Key><UploadId>${id}</UploadId></Upload>`).join('');
        return xml(request, 200, `<ListMultipartUploadsResult><Bucket>${bucket}</Bucket><IsTruncated>false</IsTruncated>${items}</ListMultipartUploadsResult>`);
      }
      return error(request, 400, 'NotImplemented', 'not implemented in the fake');
    }

    const uploadId = q.get('uploadId');
    if (method === 'POST' && q.has('uploads')) {
      const id = `upload-${nextUpload++}`;
      uploads.set(id, { key, type: request.headers.get('content-type') ?? 'binary/octet-stream', parts: new Map() });
      return xml(request, 200, `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${xmlEscape(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    }
    if (uploadId !== null) {
      const upload = uploads.get(uploadId);
      if (upload === undefined || upload.key !== key) return error(request, 404, 'NoSuchUpload', 'no such upload');
      if (method === 'PUT') {
        const partNumber = Number(q.get('partNumber'));
        if (!(Number.isInteger(partNumber) && partNumber >= 1 && partNumber <= 10_000)) return error(request, 400, 'InvalidArgument', 'bad part number');
        const etag = `"${md5(body).toString('hex')}"`;
        upload.parts.set(partNumber, { body, etag });
        return empty(request, 200, { etag });
      }
      if (method === 'GET') {
        const items = [...upload.parts.entries()]
          .sort(([a], [b]) => a - b)
          .map(([n, p]) => `<Part><PartNumber>${n}</PartNumber><ETag>${xmlEscape(p.etag)}</ETag><Size>${p.body.length}</Size></Part>`)
          .join('');
        return xml(request, 200, `<ListPartsResult><Bucket>${bucket}</Bucket><Key>${xmlEscape(key)}</Key><UploadId>${uploadId}</UploadId>${items}</ListPartsResult>`);
      }
      if (method === 'DELETE') {
        uploads.delete(uploadId);
        return empty(request, 204);
      }
      if (method === 'POST') {
        const text = new TextDecoder().decode(body);
        const listed = [...text.matchAll(/<Part>([\s\S]*?)<\/Part>/g)].map((m) => ({
          number: Number(/<PartNumber>(\d+)<\/PartNumber>/.exec(m[1] ?? '')?.[1]),
          etag: (/<ETag>([^<]*)<\/ETag>/.exec(m[1] ?? '')?.[1] ?? '').replace(/&quot;/g, '"').replace(/^"?(.*?)"?$/, '"$1"'),
        }));
        if (listed.length === 0) return error(request, 400, 'MalformedXML', 'no parts');
        const chunks: Uint8Array[] = [];
        for (const [i, part] of listed.entries()) {
          const stored = upload.parts.get(part.number);
          if (stored === undefined || stored.etag !== part.etag) return error(request, 400, 'InvalidPart', `part ${part.number} is missing or its ETag differs`);
          if (i > 0 && (listed[i - 1]?.number ?? 0) >= part.number) return error(request, 400, 'InvalidPartOrder', 'parts must ascend');
          if (i < listed.length - 1 && stored.body.length < minPart) return error(request, 400, 'EntityTooSmall', `part ${part.number} is below the minimum`);
          chunks.push(stored.body);
        }
        const digest = createHash('md5');
        for (const part of listed) digest.update(md5(upload.parts.get(part.number)?.body ?? new Uint8Array()));
        const etag = `"${digest.digest('hex')}-${listed.length}"`;
        objects.set(key, { body: concat(chunks), type: upload.type, etag });
        uploads.delete(uploadId);
        return xml(
          request,
          200,
          `<CompleteMultipartUploadResult><Location>${xmlEscape(url.origin + url.pathname)}</Location><Bucket>${bucket}</Bucket><Key>${xmlEscape(key)}</Key><ETag>${xmlEscape(etag)}</ETag></CompleteMultipartUploadResult>`,
        );
      }
      return error(request, 405, 'MethodNotAllowed', 'method not allowed');
    }

    const copySource = request.headers.get('x-amz-copy-source');
    if (method === 'PUT' && copySource !== null) {
      const source = decodeURIComponent(copySource).replace(/^\//, '');
      const from = source.startsWith(`${bucket}/`) ? objects.get(source.slice(bucket.length + 1)) : undefined;
      if (from === undefined) return error(request, 404, 'NoSuchKey', 'no such source key');
      const ifMatch = request.headers.get('x-amz-copy-source-if-match');
      if (ifMatch !== null && ifMatch.replace(/"/g, '') !== from.etag.replace(/"/g, '')) {
        return error(request, 412, 'PreconditionFailed', 'At least one of the pre-conditions you specified did not hold');
      }
      objects.set(key, { body: from.body.slice(), type: from.type, etag: from.etag });
      return xml(request, 200, `<CopyObjectResult><ETag>${xmlEscape(from.etag)}</ETag><LastModified>${new Date(now()).toISOString()}</LastModified></CopyObjectResult>`);
    }
    if (method === 'PUT') {
      if (q.has('partNumber')) return error(request, 400, 'InvalidArgument', 'a part needs an uploadId');
      if (request.headers.get('content-length') === null) return error(request, 411, 'MissingContentLength', 'content-length is required');
      const etag = `"${md5(body).toString('hex')}"`;
      objects.set(key, { body, type: request.headers.get('content-type') ?? 'binary/octet-stream', etag });
      return empty(request, 200, { etag });
    }
    const object = objects.get(key);
    if (method === 'HEAD' || method === 'GET') {
      if (object === undefined) return method === 'HEAD' ? empty(request, 404) : error(request, 404, 'NoSuchKey', 'no such key');
      const headers: Record<string, string> = {
        'content-type': q.get('response-content-type') ?? object.type,
        'content-length': String(object.body.length),
        etag: object.etag,
      };
      const disposition = q.get('response-content-disposition');
      if (disposition !== null) headers['content-disposition'] = disposition;
      return new Response(object.body, { status: 200, headers: { ...cors(request), ...headers } });
    }
    if (method === 'DELETE') {
      objects.delete(key);
      return empty(request, 204);
    }
    return error(request, 405, 'MethodNotAllowed', 'method not allowed');
  }

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const response = await handle(request);
      log.push({ method: request.method, path: new URL(request.url).pathname, status: response.status });
      return response;
    },
  });
  const endpoint = `http://127.0.0.1:${server.port}`;
  return {
    endpoint,
    settings: { endpoint, region, bucket, forcePathStyle: true, accessKeyId, secretAccessKey },
    objects,
    uploads,
    log,
    stop: () => server.stop(true),
  };
}
