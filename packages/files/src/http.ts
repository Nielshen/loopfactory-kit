import type { Principal } from './authorize.ts';
import type { ErrorBody, SignRequest, StartUpload } from './client.ts';
import { FilesError } from './errors.ts';
import type { FilesService } from './service.ts';

export interface FilesHandlerOptions {
  readonly service: FilesService;
  /**
   * Who is calling, from the app's own session or bearer token (for example a
   * verified Zitadel access token). `undefined` answers 401. The tenant must
   * come from the verified session, never from the request.
   */
  readonly authenticate: (request: Request) => Principal | undefined | Promise<Principal | undefined>;
  /** Where the endpoints are mounted. Default `/api/files`. */
  readonly basePath?: string;
  /** Unexpected errors land here before the 500 (default: `console.error`). */
  readonly onError?: (error: unknown, request: Request) => void;
}

/** JSON bodies are tiny; anything bigger is refused before it is parsed. */
const MAX_BODY_BYTES = 16 * 1024;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

function fail(status: number, code: string, message: string): Response {
  const body: ErrorBody = { error: { code, message } };
  return json(status, body);
}

/** Reads at most `MAX_BODY_BYTES`, refusing a larger body before or while it streams in. */
async function readCapped(request: Request): Promise<string> {
  const declared = request.headers.get('content-length');
  if (declared !== null && !(Number(declared) <= MAX_BODY_BYTES)) throw new FilesError('invalid', 'the body is too large');
  if (request.body === null) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new FilesError('invalid', 'the body is too large');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  // A JSON content type forces a CORS preflight on cross-site requests, which is the CSRF guard for cookie sessions.
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    throw new FilesError('invalid', 'send application/json');
  }
  const text = await readCapped(request);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new FilesError('invalid', 'the body is not JSON');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new FilesError('invalid', 'the body must be an object');
  return body as Record<string, unknown>;
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new FilesError('invalid', 'malformed path');
  }
}

const optionalString = (value: unknown, what: string): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new FilesError('invalid', `${what} must be a string`);
  return value;
};

/**
 * The files endpoints as one standard `fetch` handler: `(Request) =>
 * Response`. Mount it in `Bun.serve`, Hono (`app.all('/api/files/*', (c) =>
 * handler(c.req.raw))`), Elysia or anything else that speaks the Fetch API.
 * Paths outside `basePath` answer 404.
 *
 * | Method and path | What |
 * |---|---|
 * | `GET /limits` | sizes and types accepted |
 * | `GET /?owner=&cursor=&limit=` | ready files, of one owner or the tenant, a page at a time |
 * | `POST /uploads` | start an upload: `{ name, size, type, owner? }` |
 * | `POST /uploads/sign` | presign one S3 request of it (Uppy's `signRequest`) |
 * | `POST /uploads/:id/complete` | verify the object and mark the file ready |
 * | `DELETE /uploads/:id` | cancel a pending upload |
 * | `GET /:id/download?inline=1` | a short-lived download URL |
 * | `DELETE /:id` | soft delete; `?erase=1` deletes for good |
 * | `POST /erase` | erase everything of `{ owner }` (GDPR) |
 */
export function createFilesHandler(options: FilesHandlerOptions): (request: Request) => Promise<Response> {
  const { service } = options;
  const base = (options.basePath ?? '/api/files').replace(/\/$/, '');

  async function route(request: Request, principal: Principal, path: string[], url: URL): Promise<Response | undefined> {
    const { method } = request;
    const [first, second, third] = path;
    if (first === undefined) {
      if (method === 'GET') {
        const q = url.searchParams;
        const owner = q.get('owner');
        const cursor = q.get('cursor');
        const limit = q.get('limit');
        if (limit !== null && !/^\d{1,4}$/.test(limit)) throw new FilesError('invalid', 'limit must be a number');
        return json(
          200,
          await service.list(principal, {
            ...(owner === null ? {} : { owner }),
            ...(cursor === null ? {} : { cursor }),
            ...(limit === null ? {} : { limit: Number(limit) }),
          }),
        );
      }
      return undefined;
    }
    if (first === 'limits' && second === undefined && method === 'GET') return json(200, service.limits());
    if (first === 'erase' && second === undefined && method === 'POST') {
      const body = await readJson(request);
      const owner = optionalString(body.owner, 'owner');
      if (owner === undefined) throw new FilesError('invalid', 'owner is missing');
      return json(200, { erased: await service.eraseOwner(principal, owner) });
    }
    if (first === 'uploads') {
      if (second === undefined && method === 'POST') {
        const body = await readJson(request);
        const owner = optionalString(body.owner, 'owner');
        const upload = { name: body.name, size: body.size, type: body.type, ...(owner === undefined ? {} : { owner }) } as StartUpload;
        return json(201, await service.start(principal, upload));
      }
      if (second === 'sign' && third === undefined && method === 'POST') {
        const body = await readJson(request);
        const uploadId = optionalString(body.uploadId, 'uploadId');
        const { partNumber } = body;
        if (partNumber !== undefined && typeof partNumber !== 'number') throw new FilesError('invalid', 'partNumber must be a number');
        const sign = {
          method: body.method,
          key: body.key,
          ...(uploadId === undefined ? {} : { uploadId }),
          ...(partNumber === undefined ? {} : { partNumber }),
        } as SignRequest;
        return json(200, await service.sign(principal, sign));
      }
      if (second !== undefined && second !== 'sign' && third === 'complete' && method === 'POST') return json(200, { file: await service.complete(principal, second) });
      if (second !== undefined && third === undefined && method === 'DELETE') {
        await service.cancel(principal, second);
        return new Response(null, { status: 204 });
      }
      return undefined;
    }
    if (second === 'download' && third === undefined && method === 'GET') {
      return json(200, await service.download(principal, first, url.searchParams.get('inline') === '1'));
    }
    if (second === undefined && method === 'DELETE') {
      if (url.searchParams.get('erase') === '1') await service.erase(principal, first);
      else await service.remove(principal, first);
      return new Response(null, { status: 204 });
    }
    return undefined;
  }

  return async (request) => {
    const url = new URL(request.url);
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return fail(404, 'not_found', 'no such endpoint');
    try {
      const principal = await options.authenticate(request);
      if (principal === undefined) return fail(401, 'unauthenticated', 'sign in first');
      const path = url.pathname.slice(base.length).split('/').filter(Boolean).map(decodeSegment);
      return (await route(request, principal, path, url)) ?? fail(404, 'not_found', 'no such endpoint');
    } catch (error) {
      if (error instanceof FilesError) return fail(error.status, error.code, error.message);
      (options.onError ?? ((e) => console.error('files: unexpected error', e)))(error, request);
      return fail(500, 'internal', 'something went wrong');
    }
  };
}
