/**
 * Uppy as the transfer engine of the upload queue (`uploads.ts`): headless
 * `@uppy/core` and `@uppy/aws-s3`, signed by the files endpoints, straight
 * from the browser to the object store. No Uppy UI; the page draws the rows
 * with the console's own components. This module is a chunk of its own:
 * `source.tsx` imports it on the first upload.
 */
import AwsS3 from '@uppy/aws-s3';
import Uppy from '@uppy/core';
import { partSizeFor, type FilesApi, type FilesLimits } from '@loopfactory/files/client';
import type { TransferEngine, TransferEvents } from './uploads';

interface UploadMeta {
  [key: string]: unknown;
  localId: string;
  objectKey: string;
}

/**
 * Uppy as the transfer engine: one PUT up to the multipart threshold, S3
 * multipart above it, every request signed by `api.sign`. Part size and the
 * single-or-multipart choice follow the server's limits exactly, because the
 * server signs each part for its length.
 */
export function uppyEngine(api: FilesApi, limits: FilesLimits): TransferEngine {
  const uppy = new Uppy<UploadMeta, Record<string, never>>({
    autoProceed: true,
    // Our own ids, so the same file can go up twice.
    onBeforeFileAdded: (file) => ({ ...file, id: file.meta.localId }),
  });
  const events = new Map<string, TransferEvents>();
  uppy.use(AwsS3<UploadMeta, Record<string, never>>, {
    shouldUseMultipart: (file) => (file.size ?? 0) > limits.multipartThresholdBytes,
    getChunkSize: ({ size }) => partSizeFor(size, limits.partBytes),
    // The key the server chose at start; the server refuses any other.
    generateObjectKey: (file) => file.meta.objectKey,
    // Metadata would go as unsigned x-amz-meta-* headers, which stores refuse.
    allowedMetaFields: false,
    signRequest: (request) =>
      api.sign({
        method: request.method,
        key: request.key,
        ...('uploadId' in request ? { uploadId: request.uploadId } : {}),
        ...('partNumber' in request ? { partNumber: request.partNumber } : {}),
      }),
  });
  uppy.on('upload-progress', (file, progress) => {
    if (file !== undefined) events.get(file.id)?.progress(progress.bytesUploaded, progress.bytesTotal ?? file.size ?? 0);
  });
  uppy.on('upload-success', (file) => {
    if (file === undefined) return;
    events.get(file.id)?.done();
    events.delete(file.id);
    uppy.removeFile(file.id);
  });
  uppy.on('upload-error', (file, error) => {
    if (file !== undefined) events.get(file.id)?.failed(error);
  });
  return {
    send(id, file, key, on) {
      events.set(id, on);
      try {
        uppy.addFile({ name: file.name, type: file.type, data: file, meta: { localId: id, objectKey: key } });
      } catch (error) {
        events.delete(id);
        on.failed(error);
      }
    },
    retry(id) {
      void uppy.retryUpload(id);
    },
    cancel(id) {
      events.delete(id);
      // Uppy aborts a running multipart upload in the store through a signed DELETE.
      if (uppy.getFile(id) !== undefined) uppy.removeFile(id);
    },
    destroy() {
      events.clear();
      uppy.destroy();
    },
  };
}
