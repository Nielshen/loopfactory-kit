/**
 * The typed client. It knows the server's endpoints by type only, so nothing
 * of the server reaches the browser:
 *
 *   import type { Api } from "../routes.ts";
 *   const api = createClient<Api>();
 *   const page = await api("GET /api/items", { query: { limit: 20 } });
 */
import type { Endpoint } from "./endpoint.ts";
import type { AnySchema, Infer, Issue, Shape, ShapeType } from "./schema.ts";

type Part<Name extends string, X extends Shape> = keyof X extends never
  ? unknown
  : {} extends ShapeType<X>
    ? { readonly [K in Name]?: ShapeType<X> }
    : { readonly [K in Name]: ShapeType<X> };

// `any`: whatever context the server's handlers get.
type InputOf<E> = E extends Endpoint<any, infer P, infer Q, infer B, any> ? Part<"params", P> & Part<"query", Q> & Part<"body", B> : never;
// `any`: as above.
type OutputOf<E> = E extends Endpoint<any, any, any, any, infer O> ? (O extends AnySchema ? Infer<O> : undefined) : never;

interface Options {
  readonly signal?: AbortSignal;
  readonly headers?: Readonly<Record<string, string>>;
}
type Arguments<E> = {} extends InputOf<E> ? [input?: InputOf<E> & Options] : [input: InputOf<E> & Options];

export type Client<Api> = <K extends keyof Api & string>(route: K, ...input: Arguments<Api[K]>) => Promise<OutputOf<Api[K]>>;

/** The server said no. `fields` names the inputs it refused. */
export class ApiError extends Error {
  override readonly name = "ApiError";
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: readonly Issue[] = [],
    readonly requestId: string | null = null,
  ) {
    super(message);
  }
}

/** `base` is empty in the browser: the page and the API have one origin. */
export function createClient<Api>(base = "", send: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init)): Client<Api> {
  const call = async (route: string, input: Options & { params?: object; query?: object; body?: object } = {}) => {
    const [method = "GET", pattern = "/"] = route.split(" ");
    const params = new Map(Object.entries(input.params ?? {}));
    const path = pattern.replace(/:(\w+)/g, (_, name: string) => {
      const value = String(params.get(name) ?? "");
      // They would name another path, or none.
      if (["", ".", ".."].includes(value)) throw new TypeError(`${route}: \`${name}\` cannot be ${JSON.stringify(value)}`);
      return encodeURIComponent(value);
    });
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(input.query ?? {})) {
      for (const each of Array.isArray(value) ? value : [value]) if (each !== undefined) search.append(name, String(each));
    }
    const response = await send(`${base}${path}${search.size > 0 ? `?${search}` : ""}`, {
      method,
      headers: { ...input.headers, ...(input.body === undefined ? {} : { "content-type": "application/json" }) },
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    const text = await response.text();
    if (response.ok) return text === "" ? undefined : JSON.parse(text);
    // A gateway in between may answer with something else than our JSON.
    let failure: { error?: string; message?: string; fields?: Issue[] } = {};
    try {
      failure = JSON.parse(text);
    } catch {}
    const code = failure.error ?? "unknown";
    throw new ApiError(response.status, code, failure.message ?? `${route}: ${response.status} ${code}`, failure.fields, response.headers.get("x-request-id"));
  };
  return call as Client<Api>;
}
