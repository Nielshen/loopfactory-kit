/**
 * The files endpoints and a fake S3 in a process of their own, so the
 * upload tests run the browser side (headless Uppy in happy-dom) against
 * real servers, cross-origin with CORS, as in a deployment. Prints
 * `{ "api": …, "s3": … }` and serves `/__test/state` for assertions.
 *
 *   bun test/files-server.ts   # also handy to try the page against real endpoints
 */
import { createFilesHandler, createFilesService, DEFAULT_EXPIRIES, DEFAULT_LIMITS, memoryFileRepository, s3ObjectStore, type FilesEvent } from '@loopfactory/files';
import { startFakeS3 } from '@loopfactory/files/testing';

const origin = process.env.ORIGIN ?? 'http://localhost';
const MiB = 1024 * 1024;
const s3 = startFakeS3({ corsOrigins: [origin] });
const repository = memoryFileRepository();
const events: FilesEvent[] = [];
const signed: unknown[] = [];
const service = createFilesService({
  config: {
    keyPrefix: '',
    limits: { ...DEFAULT_LIMITS, multipartThresholdBytes: 6 * MiB, partBytes: 5 * MiB },
    expiries: DEFAULT_EXPIRIES,
    tenantQuotaBytes: 100 * MiB,
  },
  store: s3ObjectStore(s3.settings),
  repository,
  authorize: ({ principal, owner }) => owner === principal.subject,
  onEvent: (e) => {
    events.push(e);
  },
});
// A fixed test principal; a real app verifies its session or token here.
const handler = createFilesHandler({ service, authenticate: () => ({ tenant: 'acme', subject: 'alice' }) });

const cors = {
  'access-control-allow-origin': origin,
  'access-control-allow-methods': 'GET, POST, DELETE',
  'access-control-allow-headers': 'content-type, accept',
  vary: 'Origin',
};

const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (url.pathname === '/__test/state') {
      return Response.json(
        {
          objects: [...s3.objects].map(([key, o]) => ({ key, size: o.body.length, type: o.type })),
          multipartUploads: s3.uploads.size,
          rows: [...repository.rows.values()].map((r) => ({ name: r.name, status: r.status })),
          events: events.map((e) => [e.type, e.file.name]),
          signed,
          storeErrors: s3.log.filter((l) => l.status >= 400),
        },
        { headers: cors },
      );
    }
    if (url.pathname.endsWith('/uploads/sign')) signed.push(await request.clone().json());
    const response = await handler(request);
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    return new Response(response.body, { status: response.status, headers });
  },
});

console.log(JSON.stringify({ api: `http://127.0.0.1:${server.port}/api/files`, s3: s3.endpoint }));
