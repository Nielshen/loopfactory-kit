/**
 * Uploads for the Dateien page: a small queue of rows (what the page shows)
 * over a transfer engine (what moves the bytes). The real engine is Uppy,
 * headless: `@uppy/core` and `@uppy/aws-s3`, signed by the files endpoints,
 * straight from the browser to the object store. No Uppy UI; the page draws
 * the rows with the console's own components.
 */
import AwsS3 from '@uppy/aws-s3';
import Uppy from '@uppy/core';
import { FilesApiError, partSizeFor, typeAllowed, type FilesApi, type FilesLimits, type FileView } from '@loopfactory/files/client';

export type UploadState = 'starting' | 'uploading' | 'verifying' | 'done' | 'failed';

/** One upload as the page shows it. */
export interface UploadRow {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly state: UploadState;
  /** 0 to 1. */
  readonly progress: number;
  /** Why it failed, in words for the person. */
  readonly error?: string;
  /** A failed upload that can pick up again (not one the limits refused). */
  readonly retryable?: boolean;
  /** The server's file id, once the upload is registered. */
  readonly fileId?: string;
}

/** Moves the bytes of one registered upload; the queue does the rest. */
export interface TransferEngine {
  send(id: string, file: File, key: string, events: TransferEvents): void;
  retry(id: string): void;
  cancel(id: string): void;
  destroy(): void;
}

export interface TransferEvents {
  progress(sent: number, total: number): void;
  done(): void;
  failed(error: unknown): void;
}

export interface Uploader {
  add(files: readonly File[]): void;
  /** Stops an upload and drops it on the server. */
  cancel(id: string): void;
  retry(id: string): void;
  /** Takes a finished or failed row off the list. */
  dismiss(id: string): void;
  rows(): readonly UploadRow[];
  subscribe(listener: () => void): () => void;
  destroy(): void;
}

export type UploaderFactory = (options: { api: FilesApi; limits: FilesLimits; onUploaded: (file: FileView) => void }) => Uploader;

const MESSAGES: Readonly<Record<string, string>> = {
  quota_exceeded: 'Das Kontingent der Organisation ist voll.',
  too_large: 'Die Datei ist zu groß.',
  type_not_allowed: 'Dieser Dateityp ist nicht erlaubt.',
  unauthenticated: 'Die Sitzung ist abgelaufen. Bitte neu anmelden.',
  verification_failed: 'Die Datei kam nicht vollständig an.',
  conflict: 'Der Upload ist abgelaufen. Bitte neu starten.',
  not_found: 'Die Datei gibt es nicht mehr.',
};

export type FileTask = 'Hochladen' | 'Herunterladen' | 'Löschen' | 'Laden';

/** Words for a failed file task; server codes first, then a general one. */
export function failure(error: unknown, task: FileTask = 'Hochladen'): string {
  if (error instanceof FilesApiError) {
    if (error.code === 'forbidden') return `Keine Berechtigung zum ${task}.`;
    return MESSAGES[error.code] ?? `${task} fehlgeschlagen.`;
  }
  return `${task} fehlgeschlagen. Verbindung prüfen und erneut versuchen.`;
}

/** Checks a file against the limits before anything is asked; `undefined` when it may go. */
export function precheck(file: File, limits: FilesLimits): string | undefined {
  if (file.size > limits.maxFileBytes) return MESSAGES.too_large;
  if (!typeAllowed(file.type, limits.allowedTypes)) return MESSAGES.type_not_allowed;
  return undefined;
}

/** The queue: checks, registers with the server, hands the bytes to `engine`, then lets the server verify them. */
export function createUploadQueue({ api, limits, onUploaded, engine }: Parameters<UploaderFactory>[0] & { engine: TransferEngine }): Uploader {
  let rows: UploadRow[] = [];
  const files = new Map<string, File>();
  /** Where a failed row picks up again. */
  const resume = new Map<string, () => void>();
  const listeners = new Set<() => void>();

  const set = (id: string, change: Partial<UploadRow>) => {
    rows = rows.map((r) => (r.id === id ? { ...r, ...change } : r));
    for (const listener of listeners) listener();
  };
  const row = (id: string) => rows.find((r) => r.id === id);
  const fail = (id: string, error: unknown, again: () => void) => {
    resume.set(id, again);
    set(id, { state: 'failed', error: failure(error), retryable: true });
  };

  async function verify(id: string, fileId: string) {
    set(id, { state: 'verifying', progress: 1, error: undefined, retryable: undefined });
    try {
      const file = await api.complete(fileId);
      set(id, { state: 'done' });
      onUploaded(file);
    } catch (error) {
      fail(id, error, () => void verify(id, fileId));
    }
  }

  function transfer(id: string, fileId: string, key: string) {
    const file = files.get(id);
    if (file === undefined) return;
    set(id, { state: 'uploading', error: undefined, retryable: undefined });
    engine.send(id, file, key, {
      progress: (sent, total) => {
        if (row(id)?.state === 'uploading') set(id, { progress: total > 0 ? sent / total : 0 });
      },
      done: () => void verify(id, fileId),
      failed: (error) =>
        fail(id, error, () => {
          set(id, { state: 'uploading', error: undefined, retryable: undefined });
          engine.retry(id);
        }),
    });
  }

  async function start(id: string) {
    const file = files.get(id);
    if (file === undefined) return;
    set(id, { state: 'starting', error: undefined, retryable: undefined });
    try {
      const started = await api.start({ name: file.name, size: file.size, type: file.type });
      if (row(id) === undefined) {
        // Cancelled while it was being registered.
        void api.cancel(started.file.id).catch(() => undefined);
        return;
      }
      set(id, { fileId: started.file.id });
      transfer(id, started.file.id, started.key);
    } catch (error) {
      fail(id, error, () => void start(id));
    }
  }

  const drop = (id: string) => {
    files.delete(id);
    resume.delete(id);
    rows = rows.filter((r) => r.id !== id);
    for (const listener of listeners) listener();
  };

  return {
    add(added) {
      for (const file of added) {
        const id = crypto.randomUUID();
        const problem = precheck(file, limits);
        rows = [...rows, { id, name: file.name, size: file.size, state: problem ? 'failed' : 'starting', progress: 0, ...(problem ? { error: problem } : {}) }];
        if (problem === undefined) {
          files.set(id, file);
          void start(id);
        }
      }
      for (const listener of listeners) listener();
    },
    cancel(id) {
      const current = row(id);
      if (current === undefined || current.state === 'done') return;
      engine.cancel(id);
      if (current.fileId !== undefined) void api.cancel(current.fileId).catch(() => undefined);
      drop(id);
    },
    retry(id) {
      const again = resume.get(id);
      if (row(id)?.state !== 'failed' || again === undefined) return;
      resume.delete(id);
      again();
    },
    dismiss(id) {
      const current = row(id);
      if (current?.state === 'done') drop(id);
      else if (current?.state === 'failed') this.cancel(id);
    },
    rows: () => rows,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {
      engine.destroy();
      listeners.clear();
    },
  };
}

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

/** The real uploader: the queue on Uppy. */
export const createUppyUploader: UploaderFactory = (options) => createUploadQueue({ ...options, engine: uppyEngine(options.api, options.limits) });
