/** The component's JSON API (`src/app.rs`), typed. */

export interface ApiError {
  code: string;
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: ApiError };

export interface Note {
  id: string;
  text: string;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

async function call<T>(fetcher: Fetch, path: string, init?: RequestInit): Promise<Result<T>> {
  let res: Response;
  try {
    res = await fetcher(path, init);
  } catch {
    return { ok: false, status: 0, error: { code: 'network', message: 'the app is not reachable' } };
  }
  const body: unknown = await res.json().catch(() => null);
  if (res.ok) return { ok: true, value: body as T };
  const error = (body as { error?: ApiError } | null)?.error;
  return { ok: false, status: res.status, error: error ?? { code: 'http', message: `HTTP ${res.status}` } };
}

/** Note ids as the component accepts them: lower-case letters, digits and -, at most 64. */
export function validNoteId(id: string): boolean {
  return /^[a-z0-9-]{1,64}$/.test(id);
}

export function api(fetcher: Fetch = (input, init) => fetch(input, init)) {
  const json = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return {
    hello: () => call<{ message: string }>(fetcher, '/api/hello'),
    getNote: (id: string) => call<Note>(fetcher, `/api/notes/${encodeURIComponent(id)}`),
    putNote: (id: string, text: string) =>
      call<Note>(fetcher, `/api/notes/${encodeURIComponent(id)}`, json('PUT', { text })),
    greet: (name: string) => call<{ reply: unknown }>(fetcher, '/api/greet', json('POST', { name })),
  };
}
