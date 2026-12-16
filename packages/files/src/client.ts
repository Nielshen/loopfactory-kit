/**
 * The browser side of the files endpoints: the JSON shapes, the part-size
 * rule both sides must agree on, and a thin `fetch` client. Nothing here
 * imports the AWS SDK, so a portal bundles only this file.
 */

/** S3 never takes more parts than this. */
export const MAX_PARTS = 10_000;
/** S3's smallest part, except for the last one. */
export const MIN_PART_BYTES = 5 * 1024 * 1024;

/**
 * The part size for a multipart upload of `size` bytes: `partBytes`, at
 * least S3's 5 MiB, and large enough to stay within 10,000 parts. The server
 * signs each part for exactly this length, and Uppy's `getChunkSize` must
 * return the same, so both call this function.
 */
export function partSizeFor(size: number, partBytes: number): number {
  let chunk = Math.max(partBytes, MIN_PART_BYTES);
  if (Math.ceil(size / chunk) > MAX_PARTS) chunk = Math.ceil(size / MAX_PARTS);
  return chunk;
}

/** How many parts a multipart upload of `size` bytes has. */
export function partCountFor(size: number, partBytes: number): number {
  return Math.max(1, Math.ceil(size / partSizeFor(size, partBytes)));
}

/** The length of part `partNumber` (1-based), or `undefined` if the upload has no such part. */
export function partLength(size: number, partBytes: number, partNumber: number): number | undefined {
  const chunk = partSizeFor(size, partBytes);
  const count = partCountFor(size, partBytes);
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > count) return undefined;
  return Math.min(chunk, size - (partNumber - 1) * chunk);
}

/** Types a browser runs as a page or script when it opens them. */
export const SCRIPTABLE_TYPE = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript|application\/ecmascript|text\/ecmascript)$/;

/**
 * Whether `type` matches one of `patterns` (`image/png`, `image/*`). Lower
 * case, no parameters; `*` alone is not a pattern, list what you accept. A
 * family never covers a scriptable type: `image/*` does not admit
 * `image/svg+xml`, which must be listed by name.
 */
export function typeAllowed(type: string, patterns: readonly string[]): boolean {
  const t = type.toLowerCase();
  return patterns.some((p) => {
    const pattern = p.trim().toLowerCase();
    if (pattern.endsWith('/*')) return t.startsWith(pattern.slice(0, -1)) && t.length > pattern.length - 1 && !SCRIPTABLE_TYPE.test(t);
    return pattern === t;
  });
}

/** What the server accepts, for the upload screen to check before it asks. */
export interface FilesLimits {
  readonly maxFileBytes: number;
  /** Files up to this size go up in one PUT, larger ones as multipart. */
  readonly multipartThresholdBytes: number;
  readonly partBytes: number;
  /** Content types accepted, such as `image/*` or `application/pdf`. */
  readonly allowedTypes: readonly string[];
}

export type FileStatus = 'pending' | 'ready';

/** A file as the endpoints return it. */
export interface FileView {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly status: FileStatus;
  readonly createdAt: string;
  readonly readyAt: string | null;
}

/** What the browser asks for before it uploads a file. */
export interface StartUpload {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  /** Upload on behalf of another owner (a project, a record); the authorisation hook decides. */
  readonly owner?: string;
}

/** The answer: the pending file and the object key the server chose for it. */
export interface UploadStarted {
  readonly file: FileView;
  readonly key: string;
}

/**
 * One S3 request the browser wants signed. This is the shape of Uppy's
 * `signRequest` argument (`@uppy/aws-s3` 6): PUT without `uploadId` is a
 * single upload, POST without it creates a multipart upload, PUT with
 * `partNumber` sends a part, POST with `uploadId` completes, GET lists parts,
 * DELETE with `uploadId` aborts.
 */
export interface SignRequest {
  readonly method: 'PUT' | 'POST' | 'GET' | 'DELETE';
  readonly key: string;
  readonly uploadId?: string;
  readonly partNumber?: number;
  readonly contentType?: string;
}

/** A presigned request: the URL and the headers it was signed with (Uppy's `PresignedResponse`). */
export interface Presigned {
  readonly url: string;
  readonly key: string;
  /** Headers the browser must send as signed. `Content-Length` is signed too, but the browser sets it. */
  readonly headers: Readonly<Record<string, string>>;
  readonly expiresAt: string;
}

export interface DownloadLink {
  readonly url: string;
  readonly expiresAt: string;
}

/** The error body every endpoint answers with. */
export interface ErrorBody {
  readonly error: { readonly code: string; readonly message: string };
}

/** The files endpoints as a client sees them; the HTTP client and test doubles implement it. */
export interface FilesApi {
  limits(): Promise<FilesLimits>;
  list(owner?: string): Promise<readonly FileView[]>;
  start(upload: StartUpload): Promise<UploadStarted>;
  sign(request: SignRequest): Promise<Presigned>;
  /** After the bytes are in the store: the server checks them and marks the file ready. */
  complete(fileId: string): Promise<FileView>;
  /** Drops a pending upload. */
  cancel(fileId: string): Promise<void>;
  download(fileId: string, inline?: boolean): Promise<DownloadLink>;
  /** Moves a file to the bin (soft delete). */
  remove(fileId: string): Promise<void>;
  /** Deletes a file and its bytes for good. */
  erase(fileId: string): Promise<void>;
}

/** An error answer of the files endpoints, with its HTTP status and code. */
export class FilesApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'FilesApiError';
  }
}

export interface FilesClientOptions {
  /** Where the endpoints are mounted. Default `/api/files`. */
  readonly baseUrl?: string;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Extra headers on every call, such as an `Authorization` bearer token. */
  readonly headers?: () => Record<string, string> | Promise<Record<string, string>>;
}

/** A `FilesApi` over HTTP. Cookies go along (`credentials: 'same-origin'`). */
export function createFilesClient(options: FilesClientOptions = {}): FilesApi {
  const base = (options.baseUrl ?? '/api/files').replace(/\/$/, '');
  const doFetch = options.fetch ?? ((url: string, init: RequestInit) => globalThis.fetch(url, init));

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json', ...(await options.headers?.()) };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const init: RequestInit = { method, headers, credentials: 'same-origin' };
    if (body !== undefined) init.body = JSON.stringify(body);
    const response = await doFetch(`${base}${path}`, init);
    if (response.status === 204) return undefined as T;
    const json = (await response.json().catch(() => undefined)) as unknown;
    if (!response.ok) {
      const error = (json as Partial<ErrorBody> | undefined)?.error;
      throw new FilesApiError(response.status, error?.code ?? 'error', error?.message ?? response.statusText);
    }
    return json as T;
  }

  const id = (fileId: string) => encodeURIComponent(fileId);
  return {
    limits: () => call('GET', '/limits'),
    list: async (owner) => (await call<{ files: FileView[] }>('GET', owner === undefined ? '' : `?owner=${encodeURIComponent(owner)}`)).files,
    start: (upload) => call('POST', '/uploads', upload),
    sign: (request) => call('POST', '/uploads/sign', request),
    complete: async (fileId) => (await call<{ file: FileView }>('POST', `/uploads/${id(fileId)}/complete`)).file,
    cancel: (fileId) => call('DELETE', `/uploads/${id(fileId)}`),
    download: (fileId, inline = false) => call('GET', `/${id(fileId)}/download${inline ? '?inline=1' : ''}`),
    remove: (fileId) => call('DELETE', `/${id(fileId)}`),
    erase: (fileId) => call('DELETE', `/${id(fileId)}?erase=1`),
  };
}
