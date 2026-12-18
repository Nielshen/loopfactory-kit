import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { createFilesClient, FilesApiError, type FilesApi, type FileView, type SignRequest } from '@loopfactory/files/client';
import { nativeXhr } from '../../test/native-xhr';
import { createUploadQueue, failure, lazyEngine, precheck, type TransferEngine, type TransferEvents, type Uploader, type UploadRow } from './uploads';
import { uppyEngine } from './uppy';

const MiB = 1024 * 1024;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface State {
  objects: { key: string; size: number; type: string }[];
  multipartUploads: number;
  rows: { name: string; status: string }[];
  events: [string, string][];
  signed: SignRequest[];
  storeErrors: unknown[];
}

/**
 * The real chain: the files endpoints and a fake S3 run in their own Bun
 * process (`test/files-server.ts`), cross-origin with CORS; the page's
 * uploader runs here on headless Uppy in happy-dom, uploading with XHR like
 * a browser. Each test gets a fresh server.
 */
let server: { kill(): void } | undefined;
let base = '';
async function startServer() {
  const child = Bun.spawn([process.execPath, 'test/files-server.ts'], { cwd: `${import.meta.dir}/../..`, env: { ...process.env, ORIGIN: window.location.origin }, stdout: 'pipe', stderr: 'inherit' });
  server = child;
  const reader = child.stdout.getReader();
  let text = '';
  while (!text.includes('\n')) {
    const { value, done } = await reader.read();
    if (done) throw new Error('the files server did not start');
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  base = (JSON.parse(text.split('\n')[0] ?? '{}') as { api: string }).api;
}
const happyDomXhr = globalThis.XMLHttpRequest;
beforeAll(() => {
  globalThis.XMLHttpRequest = nativeXhr(window.location.origin) as unknown as typeof XMLHttpRequest;
});
afterAll(() => {
  globalThis.XMLHttpRequest = happyDomXhr;
  server?.kill();
});

async function stack() {
  server?.kill();
  await startServer();
  const api = createFilesClient({ baseUrl: base });
  const state = async () => (await (await fetch(base.replace('/api/files', '/__test/state'))).json()) as State;
  return { api, state };
}

async function uploader(api: FilesApi) {
  const uploaded: FileView[] = [];
  const limits = await api.limits();
  const queue = createUploadQueue({ api, limits, onUploaded: (f) => uploaded.push(f), engine: uppyEngine(api, limits) });
  cleanups.push(() => queue.destroy());
  return { queue, uploaded };
}

function settled(queue: Uploader, count: number, timeout = 15_000): Promise<readonly UploadRow[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out: ${JSON.stringify(queue.rows())}`)), timeout);
    const check = () => {
      const rows = queue.rows();
      if (rows.length >= count && rows.every((r) => r.state === 'done' || r.state === 'failed')) {
        clearTimeout(timer);
        unsubscribe();
        resolve(rows);
      }
    };
    const unsubscribe = queue.subscribe(check);
    check();
  });
}

function file(size: number, name: string, type: string): File {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i += 4096) data[i] = i % 251;
  return new File([data], name, { type });
}

describe('uploads through headless Uppy', () => {
  test('a small file goes up in one signed PUT and is verified by the server', async () => {
    const { api, state } = await stack();
    const { queue, uploaded } = await uploader(api);
    queue.add([file(70_000, 'Angebot.pdf', 'application/pdf')]);
    const [row] = await settled(queue, 1);
    expect(row?.error).toBeUndefined();
    expect(row?.state).toBe('done');
    expect(uploaded.map((f) => [f.name, f.status])).toEqual([['Angebot.pdf', 'ready']]);
    const after = await state();
    expect(after.signed.map((r) => [r.method, r.uploadId, r.partNumber])).toEqual([['PUT', undefined, undefined]]);
    expect(after.objects.map((o) => [o.size, o.type])).toEqual([[70_000, 'application/pdf']]);
    expect(after.events).toEqual([['file.uploaded', 'Angebot.pdf']]);
    // Nothing was refused by the store: no unsigned headers, no wrong sizes.
    expect(after.storeErrors).toEqual([]);
  });

  test('a large file goes up as multipart with the server part size', async () => {
    const { api, state } = await stack();
    const { queue, uploaded } = await uploader(api);
    const size = 11 * MiB + 17;
    queue.add([file(size, 'Messe.mp4', 'video/mp4')]);
    const [row] = await settled(queue, 1, 30_000);
    expect(row?.error).toBeUndefined();
    expect(row?.state).toBe('done');
    expect(uploaded[0]?.size).toBe(size);
    const after = await state();
    const kinds = after.signed.map((r) => `${r.method}${r.partNumber === undefined ? '' : ` part ${r.partNumber}`}${r.uploadId === undefined ? '' : ' +id'}`);
    expect(kinds[0]).toBe('POST');
    expect(kinds.filter((k) => k.includes('part')).sort()).toEqual(['PUT part 1 +id', 'PUT part 2 +id', 'PUT part 3 +id']);
    expect(kinds.at(-1)).toBe('POST +id');
    expect(after.objects.map((o) => [o.size, o.type])).toEqual([[size, 'video/mp4']]);
    expect(after.multipartUploads).toBe(0);
    expect(after.storeErrors).toEqual([]);
  }, 40_000);

  test('a file the limits refuse never reaches the server', async () => {
    const { api, state } = await stack();
    const { queue } = await uploader(api);
    queue.add([file(10, 'seite.html', 'text/html')]);
    const [row] = queue.rows();
    expect(row).toMatchObject({ state: 'failed', error: 'Dieser Dateityp ist nicht erlaubt.' });
    expect(row?.retryable).toBeUndefined();
    expect((await state()).rows).toEqual([]);
  });

  test('a refusal of the server shows in words and can be retried', async () => {
    const { api } = await stack();
    let refuse = true;
    const flaky: FilesApi = {
      ...api,
      start: (upload) => (refuse ? Promise.reject(new TypeError('Failed to fetch')) : api.start(upload)),
    };
    const { queue, uploaded } = await uploader(flaky);
    queue.add([file(1000, 'a.pdf', 'application/pdf')]);
    const [failed] = await settled(queue, 1);
    expect(failed).toMatchObject({ state: 'failed', retryable: true });
    expect(failed?.error).toStartWith('Hochladen fehlgeschlagen.');
    refuse = false;
    queue.retry(failed?.id ?? '');
    const [done] = await settled(queue, 1);
    expect(done?.state).toBe('done');
    expect(uploaded).toHaveLength(1);
  });

  test('cancel drops the pending upload on the server', async () => {
    const { api, state } = await stack();
    const { queue } = await uploader(api);
    queue.add([file(9 * MiB, 'gross.mp4', 'video/mp4')]);
    await new Promise<void>((resolve) => {
      const off = queue.subscribe(() => {
        if (queue.rows()[0]?.fileId !== undefined) {
          off();
          resolve();
        }
      });
    });
    expect((await state()).rows).toEqual([{ name: 'gross.mp4', status: 'pending' }]);
    queue.cancel(queue.rows()[0]?.id ?? '');
    expect(queue.rows()).toEqual([]);
    await new Promise((r) => setTimeout(r, 300));
    const after = await state();
    // A nameless tombstone may stay until the URLs signed for it expired.
    expect(after.rows.every((r) => r.status === 'cancelled' && r.name === '(erased)')).toBe(true);
    expect(after.objects).toEqual([]);
    expect(after.multipartUploads).toBe(0);
  });
});

describe('upload checks and messages', () => {
  const limits = { maxFileBytes: 100, multipartThresholdBytes: 6 * MiB, partBytes: 5 * MiB, allowedTypes: ['image/*'] };
  test('precheck refuses size and type before any request', () => {
    expect(precheck(new File([new Uint8Array(101)], 'a.png', { type: 'image/png' }), limits)).toBe('Die Datei ist zu groß.');
    expect(precheck(new File([new Uint8Array(1)], 'a.svg', { type: 'image/svg+xml' }), limits)).toBe('Dieser Dateityp ist nicht erlaubt.');
    expect(precheck(new File([new Uint8Array(1)], 'a', { type: '' }), limits)).toBe('Dieser Dateityp ist nicht erlaubt.');
    expect(precheck(new File([new Uint8Array(1)], 'a.png', { type: 'image/png' }), limits)).toBeUndefined();
  });

  test('server codes become words', () => {
    expect(failure(new FilesApiError(413, 'quota_exceeded', ''))).toBe('Das Kontingent der Organisation ist voll.');
    expect(failure(new FilesApiError(403, 'forbidden', ''), 'Löschen')).toBe('Keine Berechtigung zum Löschen.');
    expect(failure(new FilesApiError(500, 'internal', ''), 'Herunterladen')).toBe('Herunterladen fehlgeschlagen.');
  });
});

describe('the engine loaded on the first upload', () => {
  /** An engine that records what reaches it. */
  function recording() {
    const calls: string[] = [];
    const engine: TransferEngine = {
      send: (id, _file, key, events) => {
        calls.push(`send ${id} ${key}`);
        events.done();
      },
      retry: (id) => void calls.push(`retry ${id}`),
      cancel: (id) => void calls.push(`cancel ${id}`),
      destroy: () => void calls.push('destroy'),
    };
    return { calls, engine };
  }
  const events = (log: string[], id: string): TransferEvents => ({
    progress: () => undefined,
    done: () => void log.push(`done ${id}`),
    failed: (error) => void log.push(`failed ${id} ${String(error)}`),
  });
  const file = new File(['x'], 'a.txt', { type: 'text/plain' });

  test('loads nothing until a send, then once, and hands it every send that waited', async () => {
    const { calls, engine } = recording();
    let loads = 0;
    const log: string[] = [];
    const lazy = lazyEngine(async () => {
      loads += 1;
      return engine;
    });
    expect(loads).toBe(0);
    lazy.send('a', file, 'k-a', events(log, 'a'));
    lazy.send('b', file, 'k-b', events(log, 'b'));
    lazy.cancel('b');
    await Promise.resolve();
    await Promise.resolve();
    expect(loads).toBe(1);
    expect(calls).toEqual(['send a k-a']);
    lazy.send('c', file, 'k-c', events(log, 'c'));
    expect(calls).toEqual(['send a k-a', 'send c k-c']);
    expect(log).toEqual(['done a', 'done c']);
    lazy.destroy();
    expect(calls.at(-1)).toBe('destroy');
  });

  test('a load that fails fails the sends; their retry loads again', async () => {
    const { calls, engine } = recording();
    let fail = true;
    const log: string[] = [];
    const lazy = lazyEngine(async () => {
      if (fail) throw new Error('chunk gone');
      return engine;
    });
    lazy.send('a', file, 'k-a', events(log, 'a'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toEqual(['failed a Error: chunk gone']);
    fail = false;
    lazy.retry('a');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(['send a k-a']);
    expect(log.at(-1)).toBe('done a');
  });

  test('a send that failed to load goes on its retry after another send loaded the engine', async () => {
    const { calls, engine } = recording();
    let fail = true;
    const log: string[] = [];
    const lazy = lazyEngine(async () => {
      if (fail) throw new Error('chunk gone');
      return engine;
    });
    lazy.send('a', file, 'k-a', events(log, 'a'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    fail = false;
    lazy.send('b', file, 'k-b', events(log, 'b'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    lazy.retry('a');
    expect(calls).toEqual(['send b k-b', 'send a k-a']);
    expect(log).toEqual(['failed a Error: chunk gone', 'done b', 'done a']);
  });

  test('a destroy while it loads destroys what loads', async () => {
    const { calls, engine } = recording();
    const lazy = lazyEngine(async () => engine);
    lazy.send('a', file, 'k-a', events([], 'a'));
    lazy.destroy();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(['destroy']);
  });
});
