import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { S3Settings } from './config.ts';

/** One request to presign, already checked by the service. */
export type PresignOp =
  | { readonly kind: 'put'; readonly key: string; readonly size: number; readonly type: string }
  | { readonly kind: 'create'; readonly key: string; readonly type: string }
  | { readonly kind: 'part'; readonly key: string; readonly uploadId: string; readonly partNumber: number; readonly size: number }
  | { readonly kind: 'complete'; readonly key: string; readonly uploadId: string }
  | { readonly kind: 'list-parts'; readonly key: string; readonly uploadId: string }
  | { readonly kind: 'abort'; readonly key: string; readonly uploadId: string }
  | { readonly kind: 'get'; readonly key: string; readonly type: string; readonly disposition: string };

export interface PresignedOp {
  readonly url: string;
  /** Headers the URL was signed with that the browser must send (not `Content-Length`, which it sets itself). */
  readonly headers: Readonly<Record<string, string>>;
}

export interface ObjectHead {
  readonly size: number;
  readonly type: string;
  readonly etag: string;
}

/** What the service needs from an object store. `s3ObjectStore` is the one on the AWS SDK. */
export interface ObjectStore {
  presign(op: PresignOp, expiresInSeconds: number): Promise<PresignedOp>;
  /** Size, type and ETag of an object, or `undefined` if there is none. */
  head(key: string): Promise<ObjectHead | undefined>;
  /**
   * Copies an object inside the bucket, on the server side; returns the
   * copy's ETag. Up to 5 GiB (single PUTs are smaller). With `ifMatch`, only
   * if the source still has that ETag (`x-amz-copy-source-if-match`); else it
   * throws, with `$metadata.httpStatusCode` 412.
   */
  copy(from: string, to: string, ifMatch?: string): Promise<string>;
  deleteObject(key: string): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
  /** Deletes every object and aborts every multipart upload under `prefix`; returns how many objects went. */
  deletePrefix(prefix: string): Promise<number>;
}

/**
 * The SDK's default since early 2025 adds CRC32 checksums to every request
 * it can; in a presigned PUT that is the checksum of an empty body, which the
 * store then rejects, and several S3-compatible stores do not support the new
 * checksums at all. Only where an operation requires one.
 */
function client(settings: S3Settings, endpoint: string | undefined): S3Client {
  return new S3Client({
    ...(endpoint === undefined ? {} : { endpoint }),
    region: settings.region,
    forcePathStyle: settings.forcePathStyle,
    credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

const unquote = (etag: string | undefined) => (etag ?? '').replace(/^"|"$/g, '');

/** An `ObjectStore` on any S3-compatible service, with the official AWS SDK v3. */
export function s3ObjectStore(settings: S3Settings): ObjectStore {
  const server = client(settings, settings.endpoint);
  // Presigned URLs carry the host the browser uses.
  const signer = settings.publicEndpoint === undefined ? server : client(settings, settings.publicEndpoint);
  const Bucket = settings.bucket;

  async function presign(op: PresignOp, expiresIn: number): Promise<PresignedOp> {
    switch (op.kind) {
      case 'put':
        // Content-Length and Content-Type are signed: the store refuses any other size or type.
        return {
          url: await getSignedUrl(signer, new PutObjectCommand({ Bucket, Key: op.key, ContentLength: op.size, ContentType: op.type }), {
            expiresIn,
            signableHeaders: new Set(['content-length', 'content-type']),
          }),
          headers: { 'content-type': op.type },
        };
      case 'create':
        return {
          url: await getSignedUrl(signer, new CreateMultipartUploadCommand({ Bucket, Key: op.key, ContentType: op.type }), {
            expiresIn,
            signableHeaders: new Set(['content-type']),
          }),
          headers: { 'content-type': op.type },
        };
      case 'part':
        return {
          url: await getSignedUrl(signer, new UploadPartCommand({ Bucket, Key: op.key, UploadId: op.uploadId, PartNumber: op.partNumber, ContentLength: op.size }), {
            expiresIn,
            signableHeaders: new Set(['content-length']),
          }),
          headers: {},
        };
      case 'complete':
        return { url: await getSignedUrl(signer, new CompleteMultipartUploadCommand({ Bucket, Key: op.key, UploadId: op.uploadId }), { expiresIn }), headers: {} };
      case 'list-parts':
        return { url: await getSignedUrl(signer, new ListPartsCommand({ Bucket, Key: op.key, UploadId: op.uploadId }), { expiresIn }), headers: {} };
      case 'abort':
        return { url: await getSignedUrl(signer, new AbortMultipartUploadCommand({ Bucket, Key: op.key, UploadId: op.uploadId }), { expiresIn }), headers: {} };
      case 'get':
        return {
          url: await getSignedUrl(
            signer,
            new GetObjectCommand({ Bucket, Key: op.key, ResponseContentType: op.type, ResponseContentDisposition: op.disposition }),
            { expiresIn },
          ),
          headers: {},
        };
    }
  }

  async function abortMultipart(key: string, uploadId: string): Promise<void> {
    try {
      await server.send(new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId }));
    } catch (error) {
      // Already completed or aborted: nothing left to abort.
      if ((error as Error).name !== 'NoSuchUpload') throw error;
    }
  }

  return {
    presign,
    abortMultipart,
    async copy(from, to, ifMatch) {
      const result = await server.send(
        new CopyObjectCommand({
          Bucket,
          Key: to,
          CopySource: `${Bucket}/${from.split('/').map(encodeURIComponent).join('/')}`,
          MetadataDirective: 'COPY',
          ...(ifMatch === undefined ? {} : { CopySourceIfMatch: `"${ifMatch}"` }),
        }),
      );
      return unquote(result.CopyObjectResult?.ETag);
    },
    async head(key) {
      try {
        const head = await server.send(new HeadObjectCommand({ Bucket, Key: key }));
        return { size: head.ContentLength ?? -1, type: head.ContentType ?? '', etag: unquote(head.ETag) };
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (status === 404 || (error as Error).name === 'NotFound') return undefined;
        throw error;
      }
    },
    async deleteObject(key) {
      await server.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
    async deletePrefix(prefix) {
      let deleted = 0;
      let token: string | undefined;
      do {
        const page = await server.send(new ListObjectsV2Command({ Bucket, Prefix: prefix, ...(token === undefined ? {} : { ContinuationToken: token }) }));
        // One DeleteObject per key: DeleteObjects needs a Content-MD5 or checksum that not every store accepts.
        for (const object of page.Contents ?? []) {
          if (object.Key === undefined) continue;
          await server.send(new DeleteObjectCommand({ Bucket, Key: object.Key }));
          deleted++;
        }
        token = page.IsTruncated === true ? page.NextContinuationToken : undefined;
      } while (token !== undefined);
      let keyMarker: string | undefined;
      let uploadIdMarker: string | undefined;
      do {
        const page = await server.send(
          new ListMultipartUploadsCommand({ Bucket, Prefix: prefix, ...(keyMarker === undefined ? {} : { KeyMarker: keyMarker, UploadIdMarker: uploadIdMarker }) }),
        );
        for (const upload of page.Uploads ?? []) {
          if (upload.Key !== undefined && upload.UploadId !== undefined) await abortMultipart(upload.Key, upload.UploadId);
        }
        keyMarker = page.IsTruncated === true ? page.NextKeyMarker : undefined;
        uploadIdMarker = page.NextUploadIdMarker;
      } while (keyMarker !== undefined);
      return deleted;
    },
  };
}
