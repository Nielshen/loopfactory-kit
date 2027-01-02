/** What the files say about an app, before anybody decides what to do about it. */
import { calls, first, matches, spans, type Place, type Repo, type RepoFile } from "./repo.ts";

interface Package {
  readonly dependencies?: Record<string, unknown>;
  readonly devDependencies?: Record<string, unknown>;
  readonly scripts?: Record<string, unknown>;
}

const POSTGRES = ["pg", "postgres", "pg-promise", "postgres.js", "slonik", "@vercel/postgres", "psycopg", "psycopg2", "psycopg2-binary", "psycopg-pool", "asyncpg", "aiopg", "pg8000"];
const DISK_DATABASE = ["better-sqlite3", "sqlite3", "sqlite", "aiosqlite", "@libsql/client"];
const OTHER_SERVICES = ["redis", "ioredis", "bullmq", "bull", "celery", "rq", "amqplib", "kafkajs", "mongodb", "mongoose", "pymongo", "mysql", "mysql2", "pymysql", "mysqlclient"];
/** Tools that turn sources into files a browser takes, with the folder they write into. */
const BUILDERS: Readonly<Record<string, string>> = { vite: "dist", astro: "dist", parcel: "dist", "react-scripts": "build", "@11ty/eleventy": "_site" };
/** A package that answers requests, so the built files are not all there is. */
const SERVERS = ["next", "nuxt", "express", "fastify", "hono", "koa", "h3", "elysia", "@sveltejs/kit", "@nestjs/core", "@astrojs/node", "@react-router/node", "@react-router/serve", "@remix-run/node", "@remix-run/serve", "@tanstack/react-start"];

/** Of an app's, all its copies together. */
export const CONNECTIONS = 3;

/** Set for every container, or by its image; `DATABASE_URL` and the like come with what `app.toml` asks for. */
const ALWAYS_SET = /^(?:PORT|HOME|PATH|PWD|TMPDIR|USER|LANG|TZ|CI|DEBUG|HOSTNAME|NODE_ENV|NODE_EXTRA_CA_CERTS|NEXT_RUNTIME|NEXT_PHASE|PYTHON\w*|PGSSLROOTCERT|LF_APP|HEALTH_PORT|PUBLIC_HOSTS|AUTH_HOSTS|CAPABILITIES|APP_SECRETS_DIR|DATABASE_PASSWORD_FILE|(?:NATS|OIDC)_\w+|DEV|PROD|MODE|SSR|BASE_URL)$/;
/** Put into the page by the build, so everybody can read them. */
const IN_THE_PAGE = /^(?:VITE|NEXT_PUBLIC|PUBLIC|REACT_APP|NUXT_PUBLIC)_/;
/** Names of files and pages about things, not of services. */
const NO_SERVICE = /(?:^|\.)(?:localhost|example\.(?:com|org|net)|w3\.org|schema\.org|json-schema\.org|schemastore\.org|github\.com|npmjs\.com|reactjs\.org|react\.dev|nextjs\.org|vite\.dev|vitejs\.dev|mozilla\.org)$|\.(?:test|example|invalid|local|internal)$/;

/** A pool in a file that says none of this is some other library's. */
const OF_POSTGRES = /["']pg["']|postgres|psycopg|asyncpg|sqlalchemy|DATABASE_/i;
/** Takes the text apart at its line ends, and not for the first line alone. */
const BOTH_LINES = /\bsplit\(\s*(?:["'`/](?:\\r\??)?\\n["'`/][^)\n]{0,10})?\)(?!\s*(?:\[0\]|\.at\(0\)))|\bsplitlines\(\)(?!\s*\[0\])|\breadlines\(\)(?!\s*\[0\])/;
/** The first line, or a file that is not named by a fixed text and is taken whole. */
const ONE_LINE = new RegExp(
  [
    String.raw`\b(?:split(?:lines)?|readlines)\([^)\n]{0,40}\)\s*(?:\[0\]|\.at\(0\))`,
    String.raw`\breadline\(\)`,
    String.raw`(?:\breadFile(?:Sync)?\((?!\s*["'\x60])[^)]{0,120}\)|\bBun\.file\((?!\s*["'\x60])[^)]{0,80}\)\.text\(\)|(?<!\(["'][^"'\n]{0,80}["']\)\.)\bread_text\([^)]{0,40}\)|\.read\(\))\s*\)?\s*\.(?:trim(?:End)?|r?strip)\(\)\s*(?:;|\)|,|$)`,
  ].join("|"),
  "gm",
);

export interface Facts {
  readonly recipe: RepoFile | undefined;
  readonly packages: ReadonlySet<string>;
  /** Packages a build elsewhere cannot fetch: from a path, a workspace or over SSH. */
  readonly unreachable: readonly string[];
  readonly postgres: string | undefined;
  readonly disk: string | undefined;
  readonly services: readonly string[];
  readonly supabase: boolean;
  /** The folder of the built files, for an app that is nothing but those. */
  readonly builtOnly: string | undefined;
  readonly envExample: readonly string[];
  /** The names the code reads, with the first place, without those the platform sets. */
  readonly env: ReadonlyMap<string, Place>;
  readonly pageEnv: ReadonlyMap<string, Place>;
  /** Hosts in `https://…` in code that is not a page's. */
  readonly hosts: ReadonlyMap<string, Place>;
  readonly readsPasswordFile: boolean;
  /** `pg` is given a URL and a password: it takes the one in the URL, also when that is empty. */
  readonly passwordUnused: Place | undefined;
  /** Takes the password file's first line, or the whole file, as the one password. */
  readonly oneLine: Place | undefined;
  /** More connections than an app has. */
  readonly connections: Place | undefined;
  /** `create table` in code, which the app's own role may not do. */
  readonly table: Place | undefined;
  readonly says8080: boolean;
  readonly health: boolean;
  /** Listens where only the container itself reaches it. */
  readonly localOnly: Place | { readonly file: string } | undefined;
}

export function look(repo: Repo): Facts {
  const { code } = repo;
  const own = readPackage(repo.text("package.json"));
  const packages = new Set([...Object.keys(own.dependencies ?? {}), ...pythonPackages(repo)]);
  const has = (names: readonly string[]) => names.filter((name) => packages.has(name));
  const recipeName = ["Containerfile", "Dockerfile"].find((name) => repo.names.has(name));
  const recipeText = recipeName === undefined ? undefined : repo.text(recipeName);
  const recipe = recipeName === undefined || recipeText === undefined ? undefined : { path: recipeName, text: recipeText };
  const starts = [...(recipe ? [recipe] : []), ...["package.json", "Procfile"].flatMap((path) => ({ path, text: repo.text(path) ?? "" }))];
  const running = [...code, ...starts];
  // The kit's part of a template knows these rules itself.
  const theirs = repo.names.has("PROTECTED") ? code.filter(({ path }) => !path.startsWith("src/kit/")) : code;

  const prisma = repo.text("prisma/schema.prisma");
  const postgres = has(POSTGRES)[0] ?? (prisma !== undefined && /provider\s*=\s*"postgres(?:ql)?"/.test(prisma) ? "prisma" : undefined);
  const builder = Object.keys({ ...own.dependencies, ...own.devDependencies }).find((name) => name in BUILDERS);
  const noServer = recipeName === undefined && postgres === undefined && has(SERVERS).length === 0 && !hasPython(repo);
  const plainPage = repo.names.has("index.html") && own.scripts === undefined ? "." : undefined;

  const env = new Map<string, Place>();
  const pageEnv = new Map<string, Place>();
  const inRecipe = new Set([...(recipe?.text.matchAll(/\b([A-Z][A-Z0-9_]*)=/g) ?? [])].map(([, name]) => name));
  for (const { file, line, match } of matches(code, /(?:(?:process|Bun|import\.meta)\.env\.|(?:process|Bun)\.env\[["']|os\.environ\[["']|os\.environ\.get\(\s*["']|os\.getenv\(\s*["']|Deno\.env\.get\(\s*["'])([A-Z][A-Z0-9_]*)/g)) {
    const name = match[1] ?? "";
    if (ALWAYS_SET.test(name) || inRecipe.has(name)) continue;
    const map = IN_THE_PAGE.test(name) ? pageEnv : env;
    if (!map.has(name)) map.set(name, { file, line });
  }

  const hosts = new Map<string, Place>();
  // A quote in front, so a link in a text or a page's `href` does not count; no name and password in front of the host.
  for (const { file, line, match } of matches(code, /(?<!href=\{?|src=\{?)["'`]https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=(?::\d+)?(?:[/"'`?]|$))/g)) {
    const host = match[1] ?? "";
    if (!NO_SERVICE.test(host) && !hosts.has(host)) hosts.set(host, { file, line });
  }

  return {
    recipe,
    packages,
    unreachable: Object.entries({ ...own.dependencies, ...own.devDependencies }).flatMap(([name, version]) => (typeof version === "string" && /^(?:workspace:|file:|link:|git\+ssh:|git@)/.test(version) ? [name] : [])),
    postgres,
    disk: has(DISK_DATABASE)[0] ?? (first(code, /^\s*(?:import|from) sqlite3\b|["'](?:bun|node):sqlite["']/g) ? "sqlite" : undefined),
    services: has(OTHER_SERVICES),
    supabase: packages.has("@supabase/supabase-js") || packages.has("supabase"),
    builtOnly: noServer ? (builder === undefined ? plainPage : BUILDERS[builder]) : undefined,
    envExample: exampleNames(repo),
    env,
    pageEnv,
    hosts,
    readsPasswordFile: first(code, /DATABASE_PASSWORD_FILE/g) !== undefined,
    passwordUnused: place([...calls(code, /\bnew\s+(?:\w+\.)?(?:Pool|Client)\(/g)].find(({ options }) => /\bconnectionString\b/.test(options) && /(?<![.\w])password\s*[:,(}]/.test(options))),
    oneLine: place(spans(theirs.filter(({ text }) => text.includes("DATABASE_PASSWORD_FILE") && !BOTH_LINES.test(text)), ONE_LINE).next().value),
    connections: place([...calls(code.filter(({ text }) => OF_POSTGRES.test(text)), /\b(?:new\s+(?:\w+\.)?Pool|postgres|(?:Async)?ConnectionPool|create_pool|create_(?:async_)?engine)\(/g)].find(({ options }) => Number(/\b(?:max|max_size|maxsize|pool_size)\s*[:=]\s*(\d+)/.exec(options)?.[1]) > CONNECTIONS)),
    table: first(theirs, /\bcreate\s+table\b|\.create_all\(/gi),
    says8080: first(running, /\b8080\b/g) !== undefined,
    health: [...repo.names].some((name) => /(?:^|\/)healthz(?:[./]|$)/.test(name)) || first(code, /healthz/g) !== undefined,
    localOnly: localOnly(theirs, starts),
  };
}

/** The place alone, without what stands there. */
const place = (found: Place | undefined | void): Place | undefined => (found ? { file: found.file, line: found.line } : undefined);

function localOnly(code: readonly RepoFile[], starts: readonly RepoFile[]): Facts["localOnly"] {
  const said = first(code, /\.listen\([^)]{0,200}["'](?:127\.0\.0\.1|localhost)["']|\b(?:host|hostname)\s*[=:]\s*["'](?:127\.0\.0\.1|localhost)["']/g) ?? first(starts, /--(?:host|bind|hostname)[= ",]+(?:127\.0\.0\.1|localhost)|\bHOSTNAME[= ]"?(?:127\.0\.0\.1|localhost)/g);
  if (said) return said;
  // These two take 127.0.0.1 unless told otherwise.
  for (const { file, line, match } of matches(starts, /^.*\b(?:uvicorn|flask)\b.*$/g)) {
    if (/\b(?:uvicorn|flask)\b["', ]+\S/.test(match[0]) && !/pip |install/.test(match[0]) && !match[0].includes("0.0.0.0") && first(starts, /0\.0\.0\.0/g) === undefined) return { file, line };
  }
  return undefined;
}

function readPackage(text: string | undefined): Package {
  try {
    const value: unknown = JSON.parse(text ?? "{}");
    return typeof value === "object" && value !== null ? (value as Package) : {};
  } catch {
    return {};
  }
}

const pythonFiles = (repo: Repo): string[] => [...repo.names].filter((name) => /^(?:requirements[^/]*\.txt|pyproject\.toml|Pipfile)$/.test(name));
const hasPython = (repo: Repo): boolean => pythonFiles(repo).length > 0;

/** A name at the start of a line or of a quoted text, with a version, an extra or nothing behind it. */
function pythonPackages(repo: Repo): string[] {
  return pythonFiles(repo).flatMap((name) =>
    (repo.text(name) ?? "")
      .split("\n")
      .flatMap((line) => [...line.replace(/(?:^|\s)#.*$/, "").matchAll(/(?:^\s*|["'])([A-Za-z][\w.-]*)(?=\s*(?:[[<>=~!;@"']|$))/g)])
      .map(([, found]) => (found ?? "").toLowerCase().replaceAll("_", "-")),
  );
}

/** The names alone: what stands behind `=` may be a real value, also in an example, and go on over several lines. */
function exampleNames(repo: Repo): string[] {
  const text = [".env.example", ".env.sample", ".env.template"].map((name) => repo.text(name)).find((found) => found !== undefined) ?? "";
  const names: string[] = [];
  /** What ends the value that is still open. One that never ends hides the names behind it, rather than showing a piece of it. */
  let end: string | undefined;
  for (const line of text.split("\n")) {
    const bare = line.replaceAll(/\\./g, "");
    if (end !== undefined) {
      if (bare.includes(end)) end = undefined;
      continue;
    }
    const [, name, value = ""] = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=(?!=)\s*(.*)$/.exec(bare) ?? [];
    if (name !== undefined) names.push(name);
    const quote = /^["'`]/.exec(value)?.[0];
    if (quote !== undefined) end = value.includes(quote, 1) ? undefined : quote;
    else if (bare.includes("-----BEGIN") && !bare.includes("-----END")) end = "-----END";
  }
  return [...new Set(names)].filter((name) => !ALWAYS_SET.test(name) && !IN_THE_PAGE.test(name) && name !== "DATABASE_URL" && !/^(?:PG|POSTGRES)[A-Z_]+$/.test(name));
}
