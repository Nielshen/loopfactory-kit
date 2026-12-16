/**
 * A stand-in `XMLHttpRequest` for upload tests. happy-dom's XHR sends every
 * body chunked, without `Content-Length`, which real browsers never do; a
 * store then refuses presigned uploads whose length is signed. This one sends
 * through Bun's own fetch, which sets `Content-Length` like a browser, and
 * keeps the CORS rules a browser applies to the store's answers: the
 * response needs a matching `Access-Control-Allow-Origin`, and a header
 * outside the safelist (such as `ETag`) is readable only when exposed.
 * Covers what Uppy's `fetcher` uses, nothing more.
 */
const SAFELISTED = new Set(['cache-control', 'content-language', 'content-length', 'content-type', 'expires', 'last-modified', 'pragma']);

type Progress = { lengthComputable: boolean; loaded: number; total: number };

export function nativeXhr(pageOrigin: string) {
  const nativeFetch = (globalThis as { nativeFetch?: typeof fetch }).nativeFetch;
  if (nativeFetch === undefined) throw new Error('test/setup.ts must keep the native fetch');

  return class NativeXhr {
    static readonly DONE = 4;
    readyState = 0;
    status = 0;
    statusText = '';
    responseText = '';
    responseType = '';
    withCredentials = false;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readonly upload: { onprogress: ((event: Progress) => void) | null } = { onprogress: null };
    #method = 'GET';
    #url = '';
    #headers: Record<string, string> = {};
    #response: Response | undefined;
    /** happy-dom replaces AbortController, and Bun's fetch refuses its signals: an aborted request just ends unseen. */
    #aborted = false;

    open(method: string, url: string) {
      this.#method = method;
      this.#url = url;
      this.readyState = 1;
    }

    setRequestHeader(name: string, value: string) {
      this.#headers[name] = value;
    }

    getResponseHeader(name: string): string | null {
      const response = this.#response;
      if (response === undefined) return null;
      const lower = name.toLowerCase();
      const crossOrigin = new URL(this.#url).origin !== pageOrigin;
      const exposed = (response.headers.get('access-control-expose-headers') ?? '').toLowerCase().split(',').map((h) => h.trim());
      if (crossOrigin && !SAFELISTED.has(lower) && !exposed.includes(lower) && !exposed.includes('*')) return null;
      return response.headers.get(name);
    }

    abort() {
      this.#aborted = true;
      this.readyState = 4;
    }

    send(body: unknown) {
      void (async () => {
        try {
          const data = body !== null && typeof body === 'object' && 'arrayBuffer' in body ? new Uint8Array(await (body as Blob).arrayBuffer()) : (body as string | Uint8Array<ArrayBuffer> | null);
          const crossOrigin = new URL(this.#url).origin !== pageOrigin;
          const response = await nativeFetch(this.#url, {
            method: this.#method,
            headers: { ...this.#headers, ...(crossOrigin ? { origin: pageOrigin } : {}) },
            ...(data === null || data === undefined ? {} : { body: data }),
          });
          if (this.#aborted) return;
          const allowed = response.headers.get('access-control-allow-origin');
          if (crossOrigin && allowed !== '*' && allowed !== pageOrigin) throw new Error('blocked by CORS');
          this.#response = response;
          this.status = response.status;
          this.statusText = response.statusText;
          this.responseText = await response.text();
          const total = typeof data === 'string' ? data.length : (data?.byteLength ?? 0);
          this.upload.onprogress?.({ lengthComputable: true, loaded: total, total });
          this.readyState = 4;
          this.onload?.();
        } catch (error) {
          if (this.#aborted) return;
          if (process.env.DEBUG_XHR) console.error(error);
          this.status = 0;
          this.readyState = 4;
          this.onerror?.();
        }
      })();
    }
  };
}
