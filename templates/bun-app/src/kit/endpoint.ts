/**
 * An endpoint is one value: what goes in, what comes out, and the handler.
 * The server checks both directions with it and `client.ts` takes its types
 * from it, so there is nothing to keep in step.
 */
import { DatabaseUnavailable, sqlState } from "./db-errors.ts";
import { OutboundError } from "./http.ts";
import { type AnySchema, type Issue, s, type Shape, type ShapeType, type Source } from "./schema.ts";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
/** Such as `"GET /api/items/:id"`. */
export type Route = `${Method} /${string}`;

export interface Spec<P extends Shape, Q extends Shape, B extends Shape, O extends AnySchema | undefined> {
  /** One entry for each `:name` of the path. A value that does not fit answers 404. */
  readonly params?: P;
  readonly query?: Q;
  /** A JSON object. */
  readonly body?: B;
  /** Only these fields leave the server. Without it the answer is 204, empty. */
  readonly output?: O;
  /** Default 200, or 204 without `output`. */
  readonly status?: number;
  /** Of the body; default 64 KiB. */
  readonly maxBytes?: number;
}

export type Input<P extends Shape, Q extends Shape, B extends Shape> = {
  readonly params: ShapeType<P>;
  readonly query: ShapeType<Q>;
  readonly body: ShapeType<B>;
  readonly request: Request;
};

type Result<O> = O extends AnySchema ? Source<O> : void;

export interface Endpoint<Context, P extends Shape = Shape, Q extends Shape = Shape, B extends Shape = Shape, O extends AnySchema | undefined = AnySchema | undefined> {
  readonly spec: Spec<P, Q, B, O>;
  // A method, so that endpoints with different inputs fit in one table.
  handle(input: Input<P, Q, B> & Context): Promise<Result<O>>;
}

type None = Record<never, never>;

/** `endpoint(spec, handler)` for handlers that get `Context` beside the input. */
export const endpoints =
  <Context extends object>() =>
  <P extends Shape = None, Q extends Shape = None, B extends Shape = None, O extends AnySchema | undefined = undefined>(
    spec: Spec<P, Q, B, O>,
    handle: (input: Input<P, Q, B> & Context) => Promise<Result<O>>,
  ): Endpoint<Context, P, Q, B, O> => ({ spec, handle });

/** An answer other than success. `code` is for programs, `message` for people. */
export class HttpError extends Error {
  override readonly name = "HttpError";
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    readonly fields?: readonly Issue[],
    readonly headers: Readonly<Record<string, string>> = {},
  ) {
    super(message ?? "");
  }
}

/** The row, or 404 when there is none. */
export function found<T>(row: T | undefined): T {
  if (row === undefined) throw new HttpError(404, "not_found");
  return row;
}

const HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  // For data. A page needs a policy of its own.
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "cache-control": "no-store",
};
const MAX_BYTES = 64 * 1024;

// `any`: a table holds endpoints with any input.
export type Routes<Context> = Readonly<Record<Route, Endpoint<Context, any, any, any, any>>>;

interface Compiled<Context> {
  readonly route: string;
  readonly method: string;
  readonly segments: readonly string[];
  // `any`: as above.
  readonly endpoint: Endpoint<Context, any, any, any, any>;
}

/**
 * The app as one function from request to answer. `context` runs for each
 * request: the place to find out who asks, and to throw `HttpError(401, ...)`.
 */
export function createHandler<Context extends object>(
  routes: Routes<Context>,
  context: (request: Request) => Context | Promise<Context>,
  log: (entry: Record<string, unknown>) => void = (entry) => console.error(JSON.stringify(entry)),
): (request: Request) => Promise<Response> {
  // A fixed part of a path before a parameter, whatever the order in the file.
  const table = Object.entries(routes)
    .map(([route, endpoint]) => compile(route, endpoint as Compiled<Context>["endpoint"]))
    .toSorted((a, b) => (rank(a) < rank(b) ? -1 : 1));

  return async (request) => {
    const head = request.method === "HEAD";
    const method = head ? "GET" : request.method;
    const id = crypto.randomUUID();
    let route = "(none)";
    let response: Response;
    try {
      // A broken Host leaves no absolute URL.
      const url = URL.parse(request.url);
      if (url === null) throw new HttpError(400, "bad_request");
      const { pathname, searchParams } = url;
      route = pathname;
      if (pathname === "/healthz" && method === "GET") {
        response = new Response("ok", { headers: { "content-type": "text/plain; charset=utf-8" } });
      } else {
        const path = segments(pathname);
        const here = table.filter((entry) => fits(entry.segments, path));
        const match = here.find((entry) => entry.method === method);
        if (match === undefined) {
          const allowed = pathname === "/healthz" ? ["GET"] : here.map((entry) => entry.method);
          if (allowed.length === 0) throw new HttpError(404, "not_found");
          const allow = allowed.flatMap((each) => (each === "GET" ? ["GET", "HEAD"] : [each])).join(", ");
          throw new HttpError(405, "method_not_allowed", undefined, undefined, { allow });
        }
        route = match.route;
        response = await answer(match, path, searchParams, request, context);
      }
    } catch (error) {
      const shown = toHttpError(error, method === "GET");
      if (shown.status >= 500) log({ level: "error", request: id, route, ...describe(error) });
      response = Response.json(
        {
          error: shown.code,
          ...(shown.message === "" ? {} : { message: shown.message }),
          ...(shown.fields === undefined ? {} : { fields: shown.fields }),
        },
        { status: shown.status, headers: shown.headers },
      );
    }
    for (const [name, value] of Object.entries(HEADERS)) if (!response.headers.has(name)) response.headers.set(name, value);
    response.headers.set("x-request-id", id);
    return head ? new Response(null, response) : response;
  };
}

function compile<Context>(route: string, endpoint: Compiled<Context>["endpoint"]): Compiled<Context> {
  const [method = "", path = ""] = route.split(" ");
  const parts = path.split("/").slice(1);
  const names = parts.filter((part) => part.startsWith(":")).map((part) => part.slice(1));
  const declared = Object.keys(endpoint.spec.params ?? {});
  if (names.toSorted().join() !== declared.toSorted().join()) {
    throw new Error(`${route}: \`params\` must have exactly the names of the path (${names.join(", ") || "none"})`);
  }
  return { route, method, segments: parts, endpoint };
}

const rank = ({ segments: parts }: { segments: readonly string[] }) => parts.map((part) => (part.startsWith(":") ? "1" : "0")).join("");

/** The decoded parts of a path; none of them fits a path that is not valid. */
function segments(pathname: string): string[] {
  try {
    return pathname.split("/").slice(1).map(decodeURIComponent);
  } catch {
    return [];
  }
}

const fits = (pattern: readonly string[], path: readonly string[]) =>
  pattern.length === path.length && pattern.every((part, index) => (part.startsWith(":") ? path[index] !== "" : part === path[index]));

async function answer<Context extends object>(
  { endpoint, segments: pattern }: Compiled<Context>,
  path: readonly string[],
  search: URLSearchParams,
  request: Request,
  context: (request: Request) => Context | Promise<Context>,
): Promise<Response> {
  const { spec } = endpoint;
  // A page of another site must not change anything with the user's cookie.
  const site = request.headers.get("sec-fetch-site");
  if (request.method !== "GET" && request.method !== "HEAD" && site !== null && site !== "same-origin" && site !== "none") {
    throw new HttpError(403, "cross_site");
  }
  const issues: Issue[] = [];
  const params = s
    .object(spec.params ?? {})
    .read(Object.fromEntries(pattern.flatMap((part, index) => (part.startsWith(":") ? [[part.slice(1), path[index]]] : []))), "query", "params", issues);
  if (issues.length > 0) throw new HttpError(404, "not_found");
  // Who asks comes before what they ask for.
  const own = await context(request);
  const query = s.object(spec.query ?? {}).read(repeated(search), "query", "query", issues);
  const body = spec.body === undefined ? {} : s.object(spec.body).read(await json(request, spec.maxBytes ?? MAX_BYTES), "input", "body", issues);
  if (issues.length > 0) throw new HttpError(400, "invalid_input", undefined, issues);

  const input = { ...own, params, query, body, request } as Parameters<typeof endpoint.handle>[0];
  const result: unknown = await endpoint.handle(input);
  if (spec.output === undefined) return new Response(null, { status: spec.status ?? 204 });
  const output = (spec.output as AnySchema).read(result, "output", "output", issues);
  if (issues.length > 0) {
    throw new Error(`the handler's result does not fit \`output\`: ${issues.map(({ field, message }) => `${field} ${message}`).join("; ")}`);
  }
  return Response.json(output, { status: spec.status ?? 200 });
}

/** A name that comes more than once has a list, which only `s.array` accepts. */
const repeated = (search: URLSearchParams) =>
  Object.fromEntries([...new Set(search.keys())].map((name) => [name, search.getAll(name).length > 1 ? search.getAll(name) : search.get(name)]));

async function json(request: Request, maxBytes: number): Promise<unknown> {
  // Only this type makes a browser ask first when the page is of another site.
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new HttpError(415, "unsupported_media_type", "send application/json");
  }
  const tooLarge = () => new HttpError(413, "too_large", `the body may have at most ${maxBytes} bytes`);
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new HttpError(400, "invalid_json");
  }
}

/**
 * What the caller may know. The rest goes to the log, under the same
 * `x-request-id`. Only a read may simply be sent again: a write may have saved
 * something before it failed.
 */
function toHttpError(error: unknown, read: boolean): HttpError {
  if (error instanceof HttpError) return error;
  const unavailable = new HttpError(503, "unavailable", undefined, undefined, read ? { "retry-after": "2" } : {});
  if (error instanceof DatabaseUnavailable) return !read && error.outcomeUnknown ? new HttpError(503, "outcome_unknown") : unavailable;
  if (error instanceof OutboundError) return new HttpError(502, "upstream_failed");
  const state = sqlState(error);
  // Taken already, or still in use by (or pointing at) another row.
  if (state === "23505" || state === "23503") return new HttpError(409, "conflict");
  // Two transactions in each other's way: the same request may work now.
  if (state === "40001" || state === "40P01") return unavailable;
  return new HttpError(500, "internal");
}

/** For the log. Postgres's `detail` holds the row's values, so it stays out. */
export function describe(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: inWords(error) };
  const state = sqlState(error);
  return {
    error: inWords(error),
    ...(state === undefined ? {} : { sqlstate: state }),
    ...(error.cause === undefined ? {} : { cause: inWords(error.cause) }),
    stack: error.stack,
  };
}

/** Never throws: whatever was thrown, writing it to the log must not fail as well. */
function inWords(error: unknown): string {
  try {
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  } catch {
    return "something without a text was thrown";
  }
}
