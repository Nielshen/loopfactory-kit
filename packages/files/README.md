# @loopfactory/files

Customer files on any S3-compatible object store: the server presigns
uploads and downloads, the browser talks to the store directly, and the
bytes never pass through the app. Single PUT for small files, S3 multipart
for large ones, keys under a per-tenant and per-owner prefix, a quota per
tenant, metadata in Postgres, soft and hard deletion.

**Why it is a package:** it is security-relevant. Who may write where in a
shared bucket, which size and type a URL allows, and how a tenant's files
are erased must hold the same way for every customer. The upload screen is
opinionated, so it ships as a template: `templates/portal`, page Dateien.

Provider-neutral: only the S3 API through the official AWS SDK v3, with a
configurable endpoint, region and path style. No provider-specific API.
Pre-release and optional, like every package in this kit.

## How an upload works

```
browser                        app (this package)                    object store
  │ POST /uploads {name,size,type} │                                        │
  │──────────────────────────────▶│ authorize? quota? key = tenant/owner/id │
  │◀──────────── {file, key} ─────│ row: pending                            │
  │ POST /uploads/sign {PUT, key} │                                        │
  │──────────────────────────────▶│ authorize? pending? in window?          │
  │◀── presigned URL (size, type signed) ──│                               │
  │ PUT bytes ─────────────────────────────────────────────────────────────▶│ checks signature
  │ POST /uploads/:id/complete    │                                        │
  │──────────────────────────────▶│ HEAD: size and type as announced? ─────▶│
  │                               │ copy incoming/<id> → <id>, HEAD the copy│
  │◀────────── {file: ready} ─────│ row: ready, event file.uploaded         │
```

A single PUT goes to `incoming/<id>`; `complete` copies it on the store's
side to the file's final key, which the browser never had a URL for, and
checks the copy. Only one `complete` at a time may copy and verify (a lease
taken by compare-and-set in the database); a second one waits for its
answer, and only the call that makes the file ready emits `file.uploaded`.
So reusing a still-valid upload URL cannot change the verified bytes.

Above the multipart threshold the browser signs, one at a time, the create,
each part, the completion and, on cancel, the abort. A multipart upload is
assembled at the final key directly: once complete, its upload id is used up
and the server signs no new parts for a ready file, so nothing can write
there again. This is the request
model of Uppy's `@uppy/aws-s3` 6 (`signRequest`), and the portal template
uses it headless.

## Setup

```sh
bun add @loopfactory/files
```

1. **Configuration:** copy [`files.env.example`](files.env.example) into the
   app's environment. `filesConfigFromEnv()` reads it and stops at start if
   anything is missing or out of range.
2. **Database:** run [`migrations/0001_files.sql`](migrations/0001_files.sql)
   with your migration tool, or call `migrate(sql)` (idempotent). Pre-release,
   this file still changes in place; from the first release on, every schema
   change comes as a new `0002_*.sql` with `ALTER TABLE`.
3. **Bucket:** private, no public ACLs, CORS for the app's origin (below).
4. **Wire it into the app's server:**

```ts
import { createFilesHandler, createFilesService, filesConfigFromEnv, ownFilesOrAdmin, postgresFileRepository, s3ObjectStore } from '@loopfactory/files';

const config = filesConfigFromEnv();
const files = createFilesService({
  config,
  store: s3ObjectStore(config.s3),
  repository: postgresFileRepository(sql), // see "Postgres clients"
  authorize: ownFilesOrAdmin(['owner', 'admin']), // or your own rule
  onEvent: (event) => outbox.add(event), // optional, see "Events"
});

const handler = createFilesHandler({
  service: files,
  // From your verified session or bearer token, never from the request body.
  authenticate: async (request) => {
    const session = await verifySession(request);
    return session && { tenant: session.organizationId, subject: session.userId, roles: session.roles };
  },
});

Bun.serve({ fetch: (request) => (new URL(request.url).pathname.startsWith('/api/files') ? handler(request) : app(request)) });
```

The handler is a plain Fetch API function, `(Request) => Promise<Response>`,
so it mounts in `Bun.serve`, Hono (`app.all('/api/files/*', (c) => handler(c.req.raw))`),
Elysia or anything else that speaks the Fetch API.

5. **Clean up on a schedule:** `files.sweep({ retentionSeconds })` ends
   pending uploads older than the upload window, erases files soft-deleted
   longer than the retention, and deletes the bytes of tombstones and of
   leftover `incoming/` objects once every upload URL signed for them has
   expired. Run it until every count is zero, for example hourly.

### Endpoints

| Method and path | What |
|---|---|
| `GET /api/files/limits` | sizes and types accepted, for the browser's own checks |
| `GET /api/files?owner=&cursor=&limit=` | ready files of one owner, or of the tenant without `owner`; newest ready first, `{ files, next }`, up to 500 a page. A file that becomes ready later shows on a fresh first page |
| `POST /api/files/uploads` | start an upload: `{ name, size, type, owner? }` |
| `POST /api/files/uploads/sign` | presign one S3 request of it (Uppy's `signRequest` shape) |
| `POST /api/files/uploads/:id/complete` | check the object and mark the file ready |
| `DELETE /api/files/uploads/:id` | cancel a pending upload |
| `GET /api/files/:id/download?inline=1` | a short-lived download URL |
| `DELETE /api/files/:id` | soft delete (a pending upload is cancelled instead); `?erase=1` deletes for good |
| `POST /api/files/erase` | erase everything of `{ owner }` (GDPR) |

Errors answer `{ error: { code, message } }` with 400, 401, 403, 404, 409,
413, 415 or 422; anything unexpected is a 500 without details. The browser
side is `@loopfactory/files/client`: the JSON types, `createFilesClient()`
and `partSizeFor()`, with no AWS SDK in it.

### Postgres clients

The repository needs `query(text, params)` returning `{ rows }` and
`transaction(fn)`. PGlite fits as it is. For `pg` and `Bun.sql`:

```ts
// pg
const sql = {
  query: (text, params) => pool.query(text, params),
  transaction: async (run) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await run({ query: (text, params) => client.query(text, params) });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },
};

// Bun.sql
const sql = {
  query: async (text, params = []) => ({ rows: await db.unsafe(text, params) }),
  transaction: (run) => db.begin((tx) => run({ query: async (text, params = []) => ({ rows: await tx.unsafe(text, params) }) })),
};
```

## Environment variables

| Variable | Default | What |
|---|---|---|
| `FILES_S3_ENDPOINT` | AWS | the store's endpoint; set for anything but AWS |
| `FILES_S3_PUBLIC_ENDPOINT` | the endpoint | the endpoint browsers reach, when the app uses an internal one |
| `FILES_S3_REGION` | required | the store's region (any string the store accepts) |
| `FILES_S3_BUCKET` | required | one private bucket for all tenants |
| `FILES_S3_FORCE_PATH_STYLE` | `true` with an endpoint | `https://host/bucket/key` instead of `https://bucket.host/key` |
| `FILES_S3_ACCESS_KEY_ID`, `FILES_S3_SECRET_ACCESS_KEY` | required | the app's key; from the secret store, never in git |
| `FILES_KEY_PREFIX` | none | a root prefix for every key |
| `FILES_TENANT_QUOTA_BYTES` | required | bytes per tenant, unless the app passes `quotaBytes` |
| `FILES_MAX_FILE_BYTES` | 5 GiB | the largest file |
| `FILES_MULTIPART_THRESHOLD_BYTES` | 64 MiB | one PUT up to this size, multipart above (at most 5 GiB) |
| `FILES_PART_BYTES` | 16 MiB | part size, at least 5 MiB; raised to stay within 10,000 parts |
| `FILES_ALLOWED_TYPES` | images, PDF, text, CSV, ZIP, Office, MP4, WebM, MP3 | exact types or families such as `image/*`; a family never admits a scriptable type |
| `FILES_INLINE_TYPES` | PNG, JPEG, GIF, WebP, AVIF, PDF, plain text | exact types a download may show in the browser; no families, never scriptable types |
| `FILES_UPLOAD_URL_SECONDS` | 300 | lifetime of one presigned upload request |
| `FILES_DOWNLOAD_URL_SECONDS` | 60 | lifetime of a download URL |
| `FILES_UPLOAD_WINDOW_SECONDS` | 86400 | from start to complete; then the upload is refused and swept |

## Security model

- **Deny by default.** Without an `authorize` hook every call is refused.
  The hook is asked before every presigned URL (each part included),
  listing, download and deletion, with the principal, the action, the owner
  and the stored file. Only `true` allows; any other answer or a thrown
  error denies.
- **The tenant comes from the session.** `authenticate` returns the
  principal; the tenant in it scopes every key and every query. A file of
  another tenant is not found, whatever the caller's roles.
- **Keys are chosen by the server.** `[prefix/]tenants/<tenant>/owners/<owner>/<uuid>`
  for the file, `.../owners/<owner>/incoming/<uuid>` for a single PUT.
  Tenant and owner are 1 to 128 letters, digits, `_` or `-` (no dots, no
  slashes, so no `..`), the last segment is a random UUID, and the file
  name never enters the key. The browser can only sign requests for the
  upload key the server issued to a pending file of its tenant.
- **Size and type are signed.** A single PUT is signed with
  `Content-Length` and `Content-Type`; each part with its exact
  `Content-Length`, computed from the announced size; the multipart create
  with `Content-Type`. The store refuses any other length or type. After
  upload, `complete` compares the object (HEAD) with the announcement and
  deletes it on a mismatch, for stores that ignore signed headers.
- **No overwrites.** `complete` copies a single PUT to a key no URL was
  ever signed for and checks the copy; only the holder of the verify lease
  copies, and only it marks the file ready and emits. The copy is fenced
  with `x-amz-copy-source-if-match` on the ETag just read, so a holder that
  stalled past its lease never copies bytes PUT again since; any error gives
  the lease back, so a retry can start at once. A multipart object
  cannot be written again once complete. A cancel that races a complete
  changes nothing if the file became ready first. A ready file is never signed again, and a pending
  file accepts exactly one multipart upload id, claimed in one statement so
  that two racing uploads cannot both get part URLs.
- **Short lifetimes.** Upload requests 5 minutes, downloads 1 minute, the
  whole upload 24 hours by default.
- **Quota before any URL, and no bytes outside it.** Pending, ready and
  soft-deleted files count. Every signed upload URL's expiry is recorded
  (`signed_until`) before the URL is handed out. Cancelling, a failed
  verification, erasing and the sweep delete the bytes at once but keep a
  nameless tombstone that still counts while such a URL is valid (a cancelled
  upload can be PUT again until its URL expires); the first sweep after the
  URL expired deletes the bytes again and the row. A ready single-PUT file counts twice
  until its `incoming/` key can no longer be written. The check and the
  insert are one step under a per-tenant advisory lock, so parallel uploads
  cannot overshoot the quota.
- **Types.** An allowlist; a family such as `image/*` or `application/*`
  never admits a scriptable type: HTML, every XML type (`+xml` such as SVG,
  RSS or Atom, `text/xml`, XSL and XSLT, DTDs and parsed entities, which
  browsers render as XML and run XHTML `<script>` in), every JavaScript
  or ECMAScript variant, and every `multipart/*` and `message/*` type, which
  can carry HTML (MHTML, `x-mixed-replace`). Those must be named to be accepted. Downloads are
  attachments unless asked inline and the exact type is in the inline list,
  which takes no families and never a scriptable type. The file name
  (lone surrogates replaced) reaches `Content-Disposition` encoded
  (RFC 6266 and 5987), so it cannot inject headers.
- **CSRF and bodies.** Bodies must be `application/json`, which forces a
  CORS preflight on cross-site requests; DELETE needs one anyway. Bodies are
  capped at 16 KiB while they stream in. Do not add permissive CORS to the
  app's own endpoints.
- **Deletion.** `remove` hides a file at once and keeps the bytes until the
  sweep erases them after the retention. `erase` deletes the bytes now and
  the row in the first sweep after its upload URLs expired (the URL lifetime
  plus the sweep interval). `eraseOwner` (GDPR Art. 17) does that for every file of an
  owner, then deletes every object under the owner's prefix and every open
  multipart upload there. Tombstones keep size and owner, never the name.
- **Rate limits** belong at the gateway in front of the app; the quota caps
  bytes, not requests.
- **What it does not do yet:** scan content, check that the bytes match the
  declared type, or encrypt per tenant. See "Next steps".

## Events

`onEvent` receives `file.uploaded` (after verification), `file.deleted`
(soft) and `file.erased` (hard), each with the stored file. A failing hook
does not undo the change; it goes to `onEventError`. For delivery that must
not be lost, write the event to an outbox in the same transaction as your
own data, and publish from there (for example to NATS JetStream).

## Provider notes

- **CORS, needed for direct browser uploads.** On the bucket: allowed
  origins the app's origins (never `*` for a private bucket), methods `PUT`,
  `POST`, `GET`, `DELETE`, `HEAD`, allowed headers `content-type`, and
  **`ETag` in the exposed headers**: without it the browser cannot read the
  part ETags and multipart completion fails. For example, with any
  S3-compatible CLI:

  ```json
  { "CORSRules": [{ "AllowedOrigins": ["https://console.example.test"], "AllowedMethods": ["PUT", "POST", "GET", "DELETE", "HEAD"], "AllowedHeaders": ["content-type"], "ExposeHeaders": ["ETag"], "MaxAgeSeconds": 3600 }] }
  ```

  `aws s3api put-bucket-cors --bucket <bucket> --cors-configuration file://cors.json --endpoint-url <endpoint>`
- **Checksums.** AWS SDK v3 adds CRC32 checksums by default since early
  2025; in a presigned PUT that becomes the checksum of an empty body and
  every upload fails, and several S3-compatible stores do not support the new
  checksums at all. This package sets `requestChecksumCalculation` and
  `responseChecksumValidation` to `WHEN_REQUIRED`. It also deletes object by
  object instead of `DeleteObjects`, which requires a checksum.
- **Unsigned `x-amz-*` headers.** Upload URLs sign only `Content-Length`
  and `Content-Type`. AWS refuses any `x-amz-*` header that is not signed
  (`x-amz-acl`, `x-amz-copy-source`, `x-amz-meta-*`), and the test double
  does the same. Not yet checked on Hetzner Object Storage or Garage: before
  production on a store, try a presigned PUT with an extra `x-amz-acl` or
  `x-amz-copy-source` header and make sure it is refused. If a store
  accepted them, a browser could make its upload a server-side copy of
  another key, which it would need to know (a random UUID).
- **Copy preconditions.** `complete` copies with
  `x-amz-copy-source-if-match`. AWS honours it and the test double does the
  same; check on other stores that a copy with a wrong ETag answers 412.
- **Path style.** Most non-AWS stores and local test servers want
  `FILES_S3_FORCE_PATH_STYLE=true`, the default when an endpoint is set.
- **Hetzner Object Storage:** the endpoint of the bucket's location, its
  region name, path style. Keys are per project, not per bucket; tenants are
  separated by this package's prefixes and checks, not by keys.
- **AWS S3:** no endpoint, the bucket's region; virtual-hosted style is the
  default. Block Public Access stays on.
- **Garage and other self-hosted stores:** endpoint, region as configured in
  the store, path style. Check that the store supports presigned URLs with
  signed headers and bucket CORS.
- **Abandoned multipart uploads** keep their parts until aborted. The sweep
  aborts the ones it knows; where the store supports lifecycle rules, add
  `AbortIncompleteMultipartUpload` after a day as a second net (an
  unclaimed create, for example from a refused racing upload, leaves an
  empty one). A lifecycle rule cannot catch orphaned objects by prefix
  alone; that is what the tombstones and the sweep are for. Run the sweep.

## Tests

`bun test` in the kit's root. The tests run against an in-process fake S3
(`@loopfactory/files/testing`: put, get, head, delete, list and multipart,
with real SigV4 checks for presigned and header-signed requests, expiry,
S3's part rules and CORS) and against real Postgres in the process through
PGlite. No Docker. The portal's upload tests drive headless Uppy against the
endpoints and the fake S3 in a child process.

## Next steps

- **Virus scan (ClamAV):** on `file.uploaded`, a worker streams the object
  to `clamd`; until it reports clean, the file stays in a `scanning` state
  and downloads are refused. Needs a status beyond `pending`/`ready`.
- **Thumbnails and previews (imgproxy):** imgproxy reads from the bucket
  with its own read-only key and serves signed URLs per size; the app signs
  them after the same `authorize` check as a download.
- **Resumable uploads over bad networks (tusd):** multipart already resumes
  part by part within the upload window; tusd with its S3 store is the step
  if mobile clients need resume across app restarts.
- **Self-hosted or per-tenant storage (Garage, s3proxy):** Garage as the
  store for local development and tenants who want their data outside a
  cloud provider; s3proxy as a policy layer or adapter in front of other
  backends. Both keep this package unchanged, since it speaks only S3.
- **Content checks:** sniff the first bytes after upload and refuse files
  whose content does not match the declared type; SHA-256 checksums signed
  into the upload once the target stores support flexible checksums.
- **Per-tenant keys or buckets** for tenants that need hard separation,
  and server-side encryption with tenant keys where the store offers it.

## Licences

This package is FSL-1.1-ALv2 like the kit. It depends on the AWS SDK for
JavaScript v3 (Apache-2.0). The portal template's upload engine is Uppy,
only `@uppy/core` and `@uppy/aws-s3`, both MIT; no Uppy UI packages.
Tests use PGlite (Apache-2.0).
