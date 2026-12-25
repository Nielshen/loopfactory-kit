/**
 * The app's built web files, from its own pod: `loadWeb` reads a folder once,
 * at the start, and answers from memory. A request's path is only looked up in
 * that list, so none ever reaches the file system.
 *
 *   const web = await loadWeb({ dir: new URL("../dist", import.meta.url) });
 *   const handle = async (request: Request) => web.handle(request) ?? api(request);
 */
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export interface WebOptions {
  /** The folder with the built files. */
  readonly dir: string | URL;
  /** `index.html` for a page that has no file, for an app that routes in the browser. */
  readonly spa?: boolean;
  /** Dot files and source maps to serve all the same: `["/.well-known/security.txt"]`. */
  readonly include?: readonly string[];
  /** Folders in which every name changes with its content, beside the names that show a hash: `["/assets/"]`. */
  readonly immutable?: readonly string[];
  /** Added to the content security policy: `{ "connect-src": ["https://api.example.com"] }`. */
  readonly csp?: Partial<Record<Directive, readonly string[]>>;
  /** Further headers, or another value for one of `HEADERS`. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Of the folder, what is left out included; default 2,000. */
  readonly maxFiles?: number;
  /** Default 8 MiB. */
  readonly maxFileBytes?: number;
  /** Of all files together, which stay in memory; default 32 MiB. */
  readonly maxBytes?: number;
}

export interface Web {
  /** The answer, or nothing when the request is for no file: then the endpoints are asked. */
  handle(request: Request): Response | undefined;
  /** The file a request leads to, to decide first who may have it. */
  find(request: Request): Found | undefined;
  /** What is served, and the dot files and source maps that are not. */
  readonly files: readonly string[];
  readonly leftOut: readonly string[];
}

export interface Found {
  /** Of the file, such as `/members/index.html`. Decide by this and never by the address, which can be written in many ways. */
  readonly path: string;
  /** `private` for what not everybody may see: no cache in between keeps it. */
  response(visibility?: "public" | "private"): Response;
}

/** What a page may load and do: only what comes from the app itself. */
const CSP = {
  "default-src": ["'none'"],
  "script-src": ["'self'"],
  "style-src": ["'self'"],
  // `data:` as bundlers write small images into the styles.
  "img-src": ["'self'", "data:"],
  "font-src": ["'self'"],
  "connect-src": ["'self'"],
  "media-src": ["'self'"],
  "manifest-src": ["'self'"],
  "worker-src": ["'self'"],
  "form-action": ["'self'"],
  "base-uri": ["'none'"],
  "frame-ancestors": ["'none'"],
} as const;
export type Directive = keyof typeof CSP | "frame-src" | "object-src" | "style-src-attr";

/** The platform's route adds `strict-transport-security`. */
const HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  // With `no-referrer` a form would send `Origin: null`, which a sign-in refuses.
  "referrer-policy": "same-origin",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy": "camera=(), geolocation=(), microphone=()",
};
/** Follow from the file or from `csp`. */
const OWN_HEADERS = ["content-security-policy", "content-type", "content-length", "content-encoding", "content-range", "accept-ranges", "etag", "cache-control", "vary", "location"];

/** Never a file or a page: the endpoints, the sign-in and the platform's question. */
const NOT_WEB = ["/api", "/auth", "/healthz"];

const TYPES: Readonly<Record<string, string>> = {
  avif: "image/avif",
  css: "text/css; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  gif: "image/gif",
  html: "text/html; charset=utf-8",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  otf: "font/otf",
  pdf: "application/pdf",
  png: "image/png",
  svg: "image/svg+xml; charset=utf-8",
  ttf: "font/ttf",
  txt: "text/plain; charset=utf-8",
  wasm: "application/wasm",
  webm: "video/webm",
  webmanifest: "application/manifest+json; charset=utf-8",
  webp: "image/webp",
  woff: "font/woff",
  woff2: "font/woff2",
  xml: "application/xml; charset=utf-8",
};
/** A browser downloads it and does not guess. */
const UNKNOWN_TYPE = "application/octet-stream";

/** The best first. A build may lay `main.js.br` and `main.js.gz` beside `main.js`. */
const CODINGS = [
  { name: "br", ending: ".br" },
  { name: "gzip", ending: ".gz" },
] as const;

const SOURCE_MAP = /\.map(?:\.(?:br|gz|zst))?$/i;

interface Body {
  // A Blob: every answer shares its bytes, where a Uint8Array is copied into each.
  readonly blob: Blob;
  readonly etag: string;
}
interface File extends Body {
  readonly path: string;
  readonly type: string;
  readonly maxAge: string;
  readonly coded: readonly (Body & { readonly coding: string })[];
}

/** Reads the folder. A link, a file too many or one too large ends the start with a reason. */
export async function loadWeb(options: WebOptions): Promise<Web> {
  const { spa = false, include = [], immutable = [], maxFiles = 2_000, maxFileBytes = 8 * 1024 * 1024, maxBytes = 32 * 1024 * 1024 } = options;
  const dir = options.dir instanceof URL ? fileURLToPath(options.dir) : options.dir;
  const headers = { ...HEADERS, ...ownHeaders(options.headers ?? {}), "content-security-policy": policy(options.csp ?? {}) };
  const all = new Set(await list(dir, maxFiles));

  let total = 0;
  const read = async (path: string): Promise<Body> => {
    const file = Bun.file(`${dir}${path}`);
    // Before it is read: a huge one would end the process without a word.
    if (file.size > maxFileBytes) throw refused(`${path} has ${file.size} bytes, at most ${maxFileBytes} are allowed (maxFileBytes)`);
    total += file.size;
    if (total > maxBytes) throw refused(`more than ${maxBytes} bytes in all in ${dir} (maxBytes)`);
    const bytes = await file.bytes();
    return { blob: new Blob([bytes]), etag: new Bun.CryptoHasher("sha256").update(bytes).digest("base64url").slice(0, 27) };
  };

  const files = new Map<string, File>();
  const leftOut: string[] = [];
  for (const path of all) {
    if (CODINGS.some(({ ending }) => path.endsWith(ending) && all.has(path.slice(0, -ending.length)))) continue;
    if (!include.includes(path) && (path.includes("/.") || SOURCE_MAP.test(path))) {
      leftOut.push(path);
      continue;
    }
    if (isNotWeb(path)) throw refused(`${path} can never be served: ${NOT_WEB.join(", ")} belong to the endpoints, the sign-in and the platform`);
    const coded = [];
    for (const { name, ending } of CODINGS) if (all.has(path + ending)) coded.push({ coding: name, ...(await read(path + ending)) });
    const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
    const isForever = extension !== "html" && (hasHash(path) || immutable.some((folder) => path.startsWith(folder)));
    files.set(path, {
      path,
      ...(await read(path)),
      type: TYPES[extension] ?? UNKNOWN_TYPE,
      maxAge: isForever ? "max-age=31536000, immutable" : "no-cache",
      coded,
    });
  }
  for (const path of include) if (!files.has(path)) throw refused(`include names ${path}, which ${dir} does not have; write it from the folder on, as in /.well-known/security.txt`);
  for (const folder of immutable) if (!/^\/.*\/$/.test(folder)) throw refused(`immutable names ${folder}; write a folder, as in /assets/`);
  if (spa && !files.has("/index.html")) throw refused(`spa needs an index.html in ${dir}`);

  const find = (request: Request): Found | undefined => {
    if (request.method !== "GET" && request.method !== "HEAD") return undefined;
    // A broken Host leaves no absolute URL.
    const url = URL.parse(request.url);
    const path = url === null ? undefined : decodedPath(url.pathname);
    if (url === null || path === undefined || isNotWeb(path)) return undefined;
    const file = files.get(path.endsWith("/") ? `${path}index.html` : path);
    if (file !== undefined) return { path: file.path, response: (visibility) => answer(request, file, headers, visibility) };
    // Without the slash the page's relative addresses would lead beside its folder.
    const inside = files.get(`${path}/index.html`);
    if (inside !== undefined) {
      const location = `${path.split("/").map(encodeURIComponent).join("/")}/${url.search}`;
      return { path: inside.path, response: () => new Response(null, { status: 308, headers: { ...headers, location, "cache-control": "no-cache" } }) };
    }
    const index = spa && isPage(path) ? files.get("/index.html") : undefined;
    if (index !== undefined) return { path: index.path, response: (visibility) => answer(request, index, headers, visibility) };
    const missing = files.get("/404.html");
    return missing && { path: missing.path, response: () => notFound(request, missing, headers) };
  };
  return { find, handle: (request) => find(request)?.response(), files: [...files.keys()], leftOut };
}

function refused(reason: string): Error {
  return new Error(`web files: ${reason}`);
}

/** Every file below `dir`, as `/path/of/file`, always in the same order. */
async function list(dir: string, maxFiles: number): Promise<string[]> {
  const found: string[] = [];
  const folders = [""];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    const entries = await readdir(dir + folder, { withFileTypes: true }).catch((error: unknown) => {
      throw refused(`${dir + folder} cannot be read (${(error as NodeJS.ErrnoException).code}); build the pages first`);
    });
    for (const entry of entries) {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) folders.push(path);
      // A link could lead to any file of the image.
      else if (!entry.isFile()) throw refused(`${path} is no plain file`);
      else if (found.push(path) > maxFiles) throw refused(`more than ${maxFiles} files in ${dir} (maxFiles)`);
    }
  }
  return found.toSorted();
}

/** The default with the app's sources added. */
function policy(added: NonNullable<WebOptions["csp"]>): string {
  const directives = new Map<string, readonly string[]>(Object.entries(CSP));
  for (const [name, sources] of Object.entries(added)) {
    for (const source of sources) {
      // A blank, comma or semicolon would begin another source, policy or directive.
      if (!/^[!-+\--:<-~]+$/.test(source) || source === "'none'") throw refused(`csp adds sources, and ${JSON.stringify(source)} in ${name} is none`);
    }
    const all = [...(directives.get(name) ?? []), ...sources].filter((source) => source !== "'none'");
    if (all.length > 0) directives.set(name, all);
  }
  return [...directives].map(([name, sources]) => `${name} ${sources.join(" ")}`).join("; ");
}

function ownHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const entries = Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value] as const);
  for (const [name] of entries) if (OWN_HEADERS.includes(name)) throw refused(`headers cannot set ${name}${name === "content-security-policy" ? "; add to it with csp" : ", which follows from the file"}`);
  return Object.fromEntries(entries);
}

/** The path as the file system would name it, decoded once. Nothing for one that is not valid or could mean another folder. */
function decodedPath(pathname: string): string | undefined {
  try {
    const parts = pathname.split("/").map(decodeURIComponent);
    return parts.some((part) => part === "." || part === ".." || /[/\\\p{Cc}]/u.test(part)) ? undefined : parts.join("/");
  } catch {
    return undefined;
  }
}

const isNotWeb = (path: string) => NOT_WEB.some((own) => path === own || path.startsWith(`${own}/`));

/** A missing file stays missing: taken for a script, `index.html` would only confuse. */
const isPage = (path: string) => !path.includes("/.") && !path.startsWith("/assets/") && !path.slice(path.lastIndexOf("/")).includes(".");

const beforeEnding = (name: string) => new RegExp(`[-.](?:${name})(?:\\.[A-Za-z0-9]+)?\\.[A-Za-z0-9]+$`);
/** Eight letters and digits with a digit before a letter, or 16 or more hex digits: `main-96ry3rq5.js`, `main.96ry3rq5.js.map`. */
const HASHED = beforeEnding("(?=[A-Za-z0-9]{8}\\.)[A-Za-z0-9]*[0-9][A-Za-z][A-Za-z0-9]*|[0-9a-f]{16,}");
/** What a person may have named so: `400latin`, `1280x720`, `1dec2026`. */
const WORD = beforeEnding("[a-z]?[A-Z]?[a-z]*[0-9]+[A-Z]?[a-z]*[0-9]*|[A-Z]+[0-9]+[A-Z]*[0-9]*|[0-9]+[xX][0-9]+[A-Za-z]*");

/**
 * Whether the name shows a content hash, by the platform's rule for static
 * sites. In doubt it does not: that costs one question to the server, where a
 * word taken for a hash keeps an old file in browsers for a year.
 */
export const hasHash = (path: string) => HASHED.test(path) && !WORD.test(path);

function answer(request: Request, file: File, common: Readonly<Record<string, string>>, visibility: "public" | "private" = "public"): Response {
  const isHead = request.method === "HEAD";
  // A part is always one of the plain file, so parts of two answers fit together.
  const range = isHead ? null : request.headers.get("range");
  const coded = range === null ? pick(request, file) : undefined;
  const { blob } = coded ?? file;
  const etag = coded === undefined ? `"${file.etag}"` : `"${coded.etag}-${coded.coding}"`;
  const headers = new Headers({
    ...common,
    "content-type": file.type,
    "cache-control": `${visibility}, ${file.maxAge}`,
    etag,
    "accept-ranges": "bytes",
    ...(file.coded.length > 0 ? { vary: "accept-encoding" } : {}),
    ...(coded === undefined ? {} : { "content-encoding": coded.coding }),
  });
  if (knows(request.headers.get("if-none-match"), etag)) {
    headers.delete("content-type");
    headers.delete("content-encoding");
    return new Response(null, { status: 304, headers });
  }
  const condition = request.headers.get("if-range");
  const part = range !== null && (condition === null || condition === etag) ? partOf(range, blob.size) : undefined;
  if (part === "outside") {
    headers.delete("content-type");
    headers.set("cache-control", "no-store");
    headers.set("content-range", `bytes */${blob.size}`);
    return new Response(null, { status: 416, headers });
  }
  if (part !== undefined) {
    headers.set("content-range", `bytes ${part.start}-${part.end}/${blob.size}`);
    headers.set("content-length", String(part.end - part.start + 1));
    return new Response(blob.slice(part.start, part.end + 1), { status: 206, headers });
  }
  headers.set("content-length", String(blob.size));
  return new Response(isHead ? null : blob, { headers });
}

function notFound(request: Request, { blob, type }: File, common: Readonly<Record<string, string>>): Response {
  const headers = { ...common, "content-type": type, "cache-control": "no-store", "content-length": String(blob.size) };
  return new Response(request.method === "HEAD" ? null : blob, { status: 404, headers });
}

/** The best form of the file that `Accept-Encoding` allows (RFC 9110, 12.5.3), or nothing for the plain one. */
function pick(request: Request, { coded }: File) {
  const allowed = new Map<string, boolean>();
  for (const each of (request.headers.get("accept-encoding") ?? "").toLowerCase().split(",")) {
    const [coding = "", ...parameters] = each.split(";").map((part) => part.trim());
    const weight = parameters.find((parameter) => parameter.startsWith("q="))?.slice(2) ?? "1";
    allowed.set(coding, Number(weight) > 0);
  }
  return coded.find(({ coding }) => allowed.get(coding) ?? allowed.get("*") ?? false);
}

/** `If-None-Match`: one of the tags is ours, `W/` or not, or `*`. */
const knows = (header: string | null, etag: string) => header !== null && header.split(",").some((each) => ["*", etag].includes(each.trim().replace(/^W\//, "")));

/** One range of bytes, both ends included. Several, or none that is valid, count as not asked: the whole file goes out. */
function partOf(range: string, size: number): { start: number; end: number } | "outside" | undefined {
  const [, first = "", last = ""] = /^bytes=([0-9]{0,15})-([0-9]{0,15})$/.exec(range) ?? [];
  if (first === "" && last === "") return undefined;
  const start = first === "" ? Math.max(0, size - Number(last)) : Number(first);
  const end = first === "" || last === "" ? size - 1 : Math.min(Number(last), size - 1);
  if (first !== "" && last !== "" && Number(last) < start) return undefined;
  return start >= size || (first === "" && Number(last) === 0) ? "outside" : { start, end };
}
