/**
 * The files module's source: its own endpoints (`@loopfactory/files`), not
 * `/api/v1`. `main.tsx` provides the HTTP client and the Uppy uploader; the
 * Dateien entry still shows only when the session lists the `files`
 * feature, and without a provider it keeps its empty state. Uppy is not
 * in the console's first load: its chunk loads on the first upload.
 */
import { createContext, createElement, useContext, type ReactNode } from 'react';
import { createFilesClient, type FilesApi } from '@loopfactory/files/client';
import { createUploadQueue, lazyEngine, type UploaderFactory } from '@/lib/uploads';

export interface FilesSource {
  readonly files: FilesApi;
  readonly uploader: UploaderFactory;
}

const FilesContext = createContext<FilesSource | null>(null);

export function FilesProvider({ source, children }: { source: FilesSource; children?: ReactNode }): ReactNode {
  return createElement(FilesContext.Provider, { value: source }, children);
}

/** The files source, or `null` when the console runs without one. */
export function useFilesSource(): FilesSource | null {
  return useContext(FilesContext);
}

/** The files endpoints over HTTP, with Uppy moving the bytes straight to the store. */
export function httpFilesSource(): FilesSource {
  return {
    files: createFilesClient(),
    uploader: (options) =>
      createUploadQueue({
        ...options,
        engine: lazyEngine(() => import('@/lib/uppy').then((m) => m.uppyEngine(options.api, options.limits))),
      }),
  };
}
