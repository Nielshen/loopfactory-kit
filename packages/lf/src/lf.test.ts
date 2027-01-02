import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { check } from "./check.ts";
import { runCli } from "./cli.ts";
import { IN_ITS_ENV, NEXT, PYTHON, VITE_SUPABASE, type Files } from "./foreign-apps.ts";
import { init } from "./init.ts";
import { lineOf, readRepo } from "./repo.ts";
import { FAULT_RULES, HINT_RULES, OWN_FAULTS } from "./rules.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lf-"));
});
afterEach(() => rm(dir, { recursive: true }));

async function put(files: Files): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}
async function run(...args: string[]) {
  const lines: string[] = [];
  const code = await runCli(args, { out: (text) => lines.push(text), err: (text) => lines.push(text) });
  return { code, text: lines.join("\n") };
}
const rules = async () => {
  const { faults, hints } = await check(dir);
  return { faults: faults.map(({ rule }) => rule), hints: hints.map(({ rule }) => rule as string) };
};
const manifest = () => readFile(join(dir, "app.toml"), "utf8");

/** An app about which there is nothing to say. */
const FINE: Files = {
  "app.toml": 'schema = 1\n\n[network]\npublic = ["shop.example.com"]\n',
  Containerfile: 'FROM oven/bun:1\nCOPY . .\nUSER 1000:1000\nCMD ["bun", "server.ts"]\n',
  "server.ts": 'Bun.serve({ hostname: "0.0.0.0", port: 8080, routes: { "/healthz": new Response("ok") }, fetch: () => new Response("hello") });\n',
};
const DATABASE = '\n[capabilities]\npostgres = true\n\n[postgres]\npassword_file = 2\n';
const READS = { "db.ts": "export const path = process.env.DATABASE_PASSWORD_FILE;\n" };
const packages = (dependencies: Record<string, string>) => JSON.stringify({ dependencies });

test("an app that needs nothing gives an empty answer", async () => {
  await put(FINE);
  expect(await check(dir)).toEqual({ ok: true, faults: [], hints: [] });
  expect(await run("check", dir)).toEqual({ code: 0, text: "No faults." });
});

const FAULTS: Record<(typeof OWN_FAULTS)[number], Files> = {
  "manifest/missing": { Containerfile: FINE["Containerfile"] ?? "" },
  "render/static": { "app.toml": 'schema = 1\nkind = "static"\n' },
  "app/name": { "apps/Shop/app.toml": "schema = 1\n" },
  "app/recipe": { "app.toml": "schema = 1\n" },
  "app/link": {},
};
test.each(Object.entries(FAULTS))("the fault %s", async (rule, files) => {
  await put(files);
  if (rule === "app/link") {
    await put({ "elsewhere.sql": "select 1;\n", "migrations/0001_a.sql": "select 1;\n" });
    await symlink("../elsewhere.sql", join(dir, "migrations/0002_b.sql"));
  }
  expect((await rules()).faults).toContain(rule as never);
});

/** Each hint with what has to be there beside `FINE`. */
const HINTS: Record<(typeof HINT_RULES)[number], Files> = {
  "manifest/bun-exception": { "app.toml": `${FINE["app.toml"]}[[service]]\nname = "pdf"\nruntime = "bun"\n` },
  "manifest/not-everywhere": { "app.toml": `${FINE["app.toml"]}[secrets]\nmail-key = "send mail"\n` },
  "manifest/todo": { "app.toml": `${FINE["app.toml"]}[secrets]\nmail-key = "TODO: say why"\n` },
  "app/address": { "app.toml": "schema = 1\n" },
  "app/build": { Containerfile: `FROM a\nARG VERSION\n${FINE["Containerfile"]}` },
  "app/build-env": { "page.ts": "export const url = import.meta.env.VITE_API_URL;\n" },
  "app/connections": { "db.ts": 'import { Pool } from "pg";\nnew Pool({ max: 10 })\n' },
  "app/disk": { "package.json": packages({ "better-sqlite3": "12.0.0" }) },
  "app/env": { "mail.ts": "export const key = process.env.MAIL_KEY;\n" },
  "app/env-file": { ".env": "A=1\n" },
  "app/git": { ".gitmodules": "" },
  "app/health": { "server.ts": "Bun.serve({ port: 8080, fetch: () => new Response() });\n" },
  "app/host": { "server.ts": 'Bun.serve({ hostname: "127.0.0.1", port: 8080, routes: { "/healthz": new Response() } });\n' },
  "app/next": { "package.json": packages({ next: "16.5.3" }) },
  "app/outbound": { "mail.ts": 'await fetch("https://api.mail-service.eu/v1/send");\n' },
  "app/packages": { "package.json": packages({ ui: "workspace:*" }) },
  "app/partly-read": { "large.ts": `// ${"x".repeat(600 * 1024)}\n` },
  "app/password-file": { "app.toml": FINE["app.toml"] + DATABASE },
  "app/port": { "server.ts": 'Bun.serve({ port: 3000, routes: { "/healthz": new Response() } });\n' },
  "app/postgres": { "package.json": packages({ pg: "8.23.1" }) },
  "app/services": { "package.json": packages({ bullmq: "5.0.0" }) },
  "app/supabase": { "package.json": packages({ "@supabase/supabase-js": "2.121.0" }) },
  "app/tables": { "app.toml": FINE["app.toml"] + DATABASE, ...READS, "setup.ts": "await sql`create table if not exists a (id int)`;\n" },
  "app/user": { Containerfile: "FROM oven/bun:1\nEXPOSE 8080\n" },
};
test.each(Object.entries(HINTS))("the hint %s, and it alone", async (rule, files) => {
  await put({ ...FINE, ...files });
  const given = (await rules()).hints;
  // A reason that says TODO stands in [secrets], which not every environment has.
  expect(new Set(given)).toEqual(new Set(rule === "manifest/todo" ? ["manifest/not-everywhere", rule] : [rule]));
});

test("every rule is on the page, and the page has no other", async () => {
  const page = await Bun.file(new URL("../../../docs/app-rules.md", import.meta.url)).text();
  const [faults = "", hints = ""] = page.split("\n## Hints\n");
  const named = (text: string) => [...text.matchAll(/^\| `([a-z]+\/[a-z-]+)` \|/gm)].map(([, rule]) => rule ?? "").toSorted();
  expect(named(faults)).toEqual([...FAULT_RULES].toSorted());
  expect(named(hints)).toEqual([...HINT_RULES].toSorted());
});

test("the rules for migrations are those of lf-migrate", async () => {
  // Not exported there: its source is copied into a template as it is.
  const source = await Bun.file(new URL("../../migrate/src/lint.ts", import.meta.url)).text();
  const keys = ["REFUSED", "CONTRACT"].flatMap((name) => [...(source.split(`const ${name} = {`)[1]?.split("} as const;")[0] ?? "").matchAll(/^ {2}"?([a-z-]+)"?: /gm)].map(([, key]) => `migrations/${key}`));
  expect(FAULT_RULES.filter((rule) => rule.startsWith("migrations/")).toSorted()).toEqual(["migrations/file-name", ...keys].toSorted());
});

test("the answer in full: all faults at once, each with its place", async () => {
  await put({ ...FINE, "app.toml": 'schema = 1\ntypo = 1\n\n[network]\npublic = ["shop.example.com"]\n\n[capabilities]\nblobstore = true\n', "migrations/0001_a.sql": "select 1;\nbegin;\n" });
  const { code, text } = await run("check", dir, "--json");
  expect(code).toBe(1);
  const app = dir.split("/").at(-1) ?? "";
  expect(JSON.parse(text)).toEqual({
    ok: false,
    faults: [
      { rule: "manifest/unknown-field", app, file: "app.toml", line: 2, message: expect.stringContaining("typo") },
      { rule: "manifest/incompatible", app, file: "app.toml", line: 8, message: "capabilities.blobstore: no storage yet", fix: "remove capabilities.blobstore" },
      { rule: "migrations/transaction-control", app, file: "migrations/0001_a.sql", line: 2, message: expect.any(String), fix: expect.any(String) },
    ],
    hints: [],
  });
  expect((await run("check", dir)).text).toContain("- app.toml:8: capabilities.blobstore: no storage yet (manifest/incompatible)\n  Fix: remove capabilities.blobstore");
});

test("each directory in apps/ is an app, and its files are named from the repository", async () => {
  await put({ "apps/shop/app.toml": "schema = 1\n", "apps/shop/Dockerfile": "FROM a\n", "apps/blog/package.json": "{}" });
  expect((await check(dir)).faults.map(({ rule, app, file }) => [rule, app, file])).toEqual([
    ["manifest/missing", "blog", "apps/blog/app.toml"],
    ["app/recipe", "blog", undefined],
  ]);
  expect((await init(dir)).map(({ file, text }) => [file, text])).toEqual([
    ["apps/blog/app.toml", "schema = 1\n"],
    ["apps/shop/app.toml", undefined],
  ]);
});

test("a folder apps/ beside a recipe at the root: one app, until one in it has an app.toml", async () => {
  await put({ ...FINE, "apps/core/package.json": "{}" });
  await rm(join(dir, "app.toml"));
  expect((await check(dir)).faults.map(({ file }) => file)).toEqual(["app.toml"]);
  await put({ "apps/core/app.toml": "schema = 1\n" });
  expect((await check(dir)).faults.map(({ rule, app }) => [rule, app])).toEqual([["app/recipe", "core"]]);
});

test("init: one line when the app needs nothing more", async () => {
  await put({ "server.ts": FINE["server.ts"] ?? "" });
  expect((await run("init", dir)).code).toBe(0);
  expect(await manifest()).toBe("schema = 1\n");
});

test("init never overwrites a file, and says so", async () => {
  await put({ ...PYTHON, "app.toml": "schema = 1 # mine\n" });
  const { code, text } = await run("init", dir);
  expect(code).toBe(0);
  expect(text).toStartWith("app.toml is there already and stays as it is.");
  expect(await manifest()).toBe("schema = 1 # mine\n");
});

test("init: names from .env.example without a value, and hosts as a guess", async () => {
  await put({
    Containerfile: FINE["Containerfile"] ?? "",
    "server.ts": 'await fetch(`https://api.mail-service.eu/${1}`);\nconst link = "https://user:pw@private.service.eu/";\n// "https://docs.service.eu/"\n',
    ".env.example": `export MAIL_KEY=${IN_ITS_ENV}\nVITE_TITLE=x\nPORT=3000\nDATABASE_URL=postgres://a:${IN_ITS_ENV}@b/c\n`,
  });
  const { text } = await run("init", dir);
  expect(await manifest()).toBe(`schema = 1

# A name and what it is for, never the value.
[secrets]
mail-key = "TODO: say what MAIL_KEY is for, or delete this line if it is no secret"

# A guess from the code. Keep those the server itself calls, and take the # away:
# [network]
# outbound = ["api.mail-service.eu"]
`);
  expect(text).not.toContain(IN_ITS_ENV);
  expect((await rules()).faults).toEqual([]);
});

test("init says password_file = 2 only when the code reads that file", async () => {
  await put({ ...PYTHON, "db.py": 'path = os.environ["DATABASE_PASSWORD_FILE"]\n' });
  await init(dir);
  expect(await manifest()).toContain("\n[postgres]\npassword_file = 2\n");
  expect((await rules()).faults).toEqual(["app/recipe"]);
});

test("a Python app", async () => {
  await put(PYTHON);
  await init(dir);
  expect(await manifest()).toStartWith("schema = 1\n\n[capabilities]\npostgres = true\n\n# Once the code reads");
  expect(await rules()).toEqual({ faults: ["manifest/incompatible", "app/recipe"], hints: ["app/address", "app/port", "app/health", "app/tables"] });
  expect((await check(dir)).hints.at(-1)).toMatchObject({ file: "main.py", line: 12 });
  // uvicorn alone takes 127.0.0.1.
  await put({ Dockerfile: 'FROM python:3.14-slim\nRUN pip install uvicorn\nCMD ["uvicorn", "main:app", "--port", "8080"]\n' });
  expect((await check(dir)).hints).toContainEqual(expect.objectContaining({ rule: "app/host", file: "Dockerfile", line: 3 }));
});

test("a Next app", async () => {
  await put(NEXT);
  await init(dir);
  expect(await rules()).toEqual({ faults: ["manifest/incompatible", "app/recipe"], hints: ["app/address", "app/port", "app/health", "app/tables", "app/next"] });
  await put({
    "next.config.ts": 'export default { output: "standalone", images: { unoptimized: true } };\n',
    "app/page.tsx": 'export const dynamic = "force-dynamic";\n',
    "app/healthz/route.ts": "export const GET = () => new Response();\n",
    Dockerfile: 'FROM node:24\nUSER 1000\nCMD ["sh", "-c", "HOSTNAME=0.0.0.0 PORT=8080 node server.js"]\n',
  });
  expect(await rules()).toEqual({ faults: ["manifest/incompatible"], hints: ["app/address", "app/tables"] });
});

test("a page of Vite with Supabase, and nothing of its .env", async () => {
  await put(VITE_SUPABASE);
  const { text } = await run("init", dir);
  expect(await manifest()).toContain('kind = "static"');
  expect(await rules()).toEqual({ faults: ["render/static"], hints: ["app/address", "app/env-file", "app/build-env", "app/supabase"] });
  expect(text + (await run("check", dir, "--json")).text).not.toContain(IN_ITS_ENV);
});

test("no link is followed, so an example that leads to the real .env shows no name", async () => {
  await put({ ".gitignore": ".env\n", ".env": "REAL_NAME=1\n" });
  await symlink(".env", join(dir, ".env.example"));
  await init(dir);
  expect(await manifest()).toBe("schema = 1\n");
});

const GUIDE = readFileSync(join(import.meta.dir, "../../../docs/app-examples.md"), "utf8");
const example = (file: string) => new RegExp(`\`\`\`\\w+\\n((?://|#) ${file}[^]*?)\n\`\`\``).exec(GUIDE)?.[1] ?? "";

const UNUSED = ["app/password-file"];
const MANY = ["app/connections"];
test.each([
  ["a URL beside the function", "db.ts", "new Pool({ connectionString: url, max: 3, password: () => password() })", UNUSED],
  ["the same over several lines", "db.ts", "new Pool({\n  connectionString: url,\n  // ours\n  ssl: { ca },\n  async password() {\n    return word();\n  },\n})", UNUSED],
  ["the same the other way round", "db.ts", "new pg.Client({ password, connectionString })", UNUSED],
  ["a URL that holds the password", "db.ts", "new Pool({ connectionString: `postgres://${user}:${password}@${host}/a`, max: 3 })", []],
  ["a URL made of a password", "db.ts", "new Pool({ connectionString: url(password, host), max: 3 })", []],
  ["the first line alone", "db.ts", 'const word = (await readFile(path, "utf8")).split("\\n")[0]', UNUSED],
  ["the first line, at(0)", "db.ts", 'const word = (await readFile(path, "utf8")).split("\\n").at(0)', UNUSED],
  ["the whole file as one", "db.ts", 'const word = (await readFile(path, "utf8")).trim();', UNUSED],
  ["the whole file over several lines", "db.ts", 'const word = (\n  await readFile(\n    path,\n    "utf8",\n  )\n).trim();', UNUSED],
  ["the whole file with Bun", "db.ts", "const word = (await Bun.file(path).text()).trim();", UNUSED],
  ["the whole file in Python", "db.py", "word = Path(path).read_text().strip()", UNUSED],
  ["an open file in Python", "db.py", "with open(path) as file:\n    word = file.read().strip()", UNUSED],
  ["the first line in Python", "db.py", "with open(path) as file:\n    word = file.readline()", UNUSED],
  ["both lines", "db.ts", 'const lines = (await readFile(path, "utf8")).trimEnd().split("\\n"); new Pool({ ...server(), password, max: 3 })', []],
  ["both lines in two steps", "db.ts", 'const text = (await readFile(path, "utf8")).trim();\nconst [now, next] = text.split(/\\r?\\n/);', []],
  ["both lines in Python", "db.py", "text = Path(path).read_text().strip()\nlines = text.splitlines()", []],
  ["another file beside it", "db.ts", 'const version = readFileSync("VERSION", "utf8").trim();', []],
  ["another file beside it, in Python", "db.py", 'version = Path("VERSION").read_text().strip()', []],
  ["four connections", "db.ts", "new Pool({ ...server(), max: 4 })", MANY],
  ["too many over several lines", "db.ts", "new Pool({\n  ...server(),\n  // as at home\n  max: 50,\n})", MANY],
  ["too many with postgres", "db.ts", "postgres(server(), { max: 10 })", MANY],
  ["too many in psycopg", "db.py", 'AsyncConnectionPool("", kwargs={"a": 1}, max_size=10)', MANY],
  ["too many in asyncpg", "db.py", "create_pool(host=host, max_size=10)", MANY],
  ["too many in SQLAlchemy", "db.py", "create_async_engine(\n    url,\n    pool_size=5,\n)", MANY],
  ["a number that is not the pool's", "db.ts", "new Pool({ ...server(), max: 3, // max: 50\n  retry: { max: 50 } })", []],
])("the database sign-in: %s", async (_, file, code, hints) => {
  const reads = file.endsWith(".py") ? 'path = os.environ["DATABASE_PASSWORD_FILE"]' : "const path = process.env.DATABASE_PASSWORD_FILE;";
  await put({ ...FINE, "app.toml": `${FINE["app.toml"]}${DATABASE}`, "package.json": packages({ pg: "8.23.1" }), [file]: `${reads}\n${code}\n` });
  expect(await rules()).toEqual({ faults: [], hints });
});

test("a pool of another library says nothing", async () => {
  await put({ ...FINE, "work.ts": 'import { Pool } from "workers";\nnew Pool({ max: 10 });\n' });
  expect((await rules()).hints).toEqual([]);
});

test("the place is the line the call starts on", async () => {
  await put({ ...FINE, "db.ts": 'import pg from "pg";\n\n// one\nnew pg.Pool({\n  max: 10,\n});\n' });
  expect((await check(dir)).hints).toMatchObject([{ rule: "app/connections", file: "db.ts", line: 4 }]);
});

test("files made to be slow are not", async () => {
  const large = (piece: string) => piece.repeat(Math.floor((500 * 1024) / piece.length));
  const start = "DATABASE_PASSWORD_FILE ";
  await put({ ...FINE, "package.json": packages({ next: "16.5.3" }), Containerfile: `FROM a\n${large("COPY ")}`, "a.ts": start + large("new Pool({ "), "b.ts": start + large("readFile(a "), "c.ts": start + large('"'), "d.py": start + large("open(a).read() "), "e.ts": start + large("postgres(\n") });
  const from = performance.now();
  await check(dir);
  expect(performance.now() - from).toBeLessThan(3000);
});

test("the page's own code to copy gives no hint", async () => {
  const files = { "database-login.ts": example("database-login.ts"), "db.ts": example("db.ts"), "db.py": example("db.py") };
  expect(Object.values(files).every((text) => text.length > 300)).toBe(true);
  await put({ ...FINE, ...files, "app.toml": `${FINE["app.toml"]}${DATABASE}`, "package.json": packages({ pg: "8.23.1" }) });
  expect(await rules()).toEqual({ faults: [], hints: [] });
  const recipe = /### Next\.js[^]*?```dockerfile\n([^]*?)```/.exec(GUIDE)?.[1] ?? "";
  const next = { "package.json": packages({ next: "16.5.3" }), "next.config.ts": 'export default { output: "standalone", images: { unoptimized: true } };\n' };
  await put({ ...next, Containerfile: recipe });
  expect(await rules()).toEqual({ faults: [], hints: [] });
  const broken = recipe.replace(/^COPY.*static.*\n/m, "").replace(" && mkdir -p public", "").replace("PORT=8080", "PORT=8080 HOSTNAME=0.0.0.0").replace("HOSTNAME=0.0.0.0 exec ", "exec ");
  await put({ Containerfile: broken });
  const [hint, ...more] = (await check(dir)).hints;
  expect(more).toEqual([]);
  for (const part of ["HOSTNAME", ".next/static", "public/"]) expect(hint?.message).toContain(part);
  await put({ "public/logo.svg": "<svg/>" });
  expect((await check(dir)).hints[0]?.message).not.toContain("public/");
});

test("a value of several lines in .env.example gives no name, not even its last line", async () => {
  const key = (quote: string) => `SIGN_KEY=${quote}-----BEGIN KEY-----\nMII\nSECRETTAIL=\nq7RtSecretTail9ZkPw==\n-----END KEY-----${quote}\n`;
  for (const quote of ['"', "'", ""]) {
    await put({ ".env.example": `${key(quote)}JSON="{\n \\"a\\": 1,\nSECRETTAIL=\n}"\nMAIL_KEY=x\n` });
    const { text } = await run("init", dir);
    expect([...(await manifest()).matchAll(/^([a-z-]+) = "TODO/gm)].map(([, name]) => name)).toEqual(["sign-key", "json", "mail-key"]);
    expect(text.toLowerCase()).not.toContain("secrettail");
    await rm(join(dir, "app.toml"));
  }
});

test("more files than are read: the faults are the same, and the answer says that it is partial", async () => {
  await put({ ...FINE, "migrations/0001_a.sql": "begin;\ndrop table a;\n" });
  const { faults } = await check(dir);
  expect(faults.length).toBeGreaterThan(1);
  await mkdir(join(dir, "Assets"));
  await Promise.all(Array.from({ length: 5001 }, (_, at) => writeFile(join(dir, "Assets", `${at}.txt`), "")));
  expect(await check(dir)).toEqual({ ok: false, faults, hints: [expect.objectContaining({ rule: "app/partly-read" })] });
  expect((await run("init", dir)).text).toStartWith("app.toml is there already");
});

test("what the platform refuses beside the files: a link in apps/, and migrations that is no folder", async () => {
  await put({ "apps/shop/app.toml": "schema = 1\n", "apps/shop/Dockerfile": "FROM a\n", "apps/shop/migrations": "", "apps/README.md": "" });
  await symlink("shop", join(dir, "apps/blog"));
  expect((await check(dir)).faults.map(({ rule, file }) => [rule, file])).toEqual([
    ["app/link", "apps/blog"],
    ["migrations/file-name", "apps/shop/migrations"],
  ]);
});

test("a name in the repository cannot write a line or steer the terminal", async () => {
  await put({ ...FINE, "migrations/a\nNo faults.\u001b[2J.sql": "select 1;\n" });
  const { code, text } = await run("check", dir);
  expect(code).toBe(1);
  expect(text).toContain("a\\u000aNo faults.\\u001b[2J.sql");
  expect(text.split("\n")).not.toContain("No faults.");
});

test("what cannot be read: some code makes the answer partial, app.toml ends it", async () => {
  await put({ ...FINE, "data/a.ts": "", "secret.ts": "" });
  await chmod(join(dir, "data"), 0);
  await chmod(join(dir, "secret.ts"), 0);
  expect(await rules()).toEqual({ faults: [], hints: ["app/partly-read"] });
  await chmod(join(dir, "data"), 0o700);
  await chmod(join(dir, "app.toml"), 0);
  expect(await run("check", dir, "--json")).toEqual({ code: 2, text: expect.stringContaining("lf check could not go on") });
  await rm(join(dir, "app.toml"));
  await mkdir(join(dir, "app.toml"));
  expect((await run("init", dir)).code).toBe(2);
});

test("a hostile file does not hold it up", async () => {
  await put({ ...FINE, "app.toml": `${"\n".repeat(50_000)}schema = 1\n`, "min.js": "a.listen(".repeat(40_000) });
  const start = performance.now();
  await check(dir);
  expect(performance.now() - start).toBeLessThan(2000);
});

test("what may hold a secret is not opened, whatever it is called", async () => {
  const closed = [".env", ".env.local", ".env.production", "key.pem", "dump.sql", ".npmrc", "credentials.json"];
  await put(Object.fromEntries(closed.map((name) => [name, IN_ITS_ENV])));
  const repo = await readRepo(dir);
  expect(closed.map((name) => [repo.names.has(name), repo.text(name)])).toEqual(closed.map(() => [true, undefined]));
});

test("wrong use, and what does not exist yet", async () => {
  for (const word of ["login", "status", "preview"]) {
    expect(await run(word)).toEqual({ code: 2, text: expect.stringContaining(`lf ${word} does not exist yet`) });
  }
  for (const args of [[], ["push"], ["check", dir, dir], ["check", "--yaml"], ["init", dir, "--json"]]) {
    expect(await run(...args)).toEqual({ code: 2, text: expect.stringContaining("usage: lf init") });
  }
  expect(await run("check", join(dir, "nothing"))).toEqual({ code: 2, text: expect.stringContaining("no such directory") });
  expect((await run("--help")).code).toBe(0);
});

test("the line of a field, or of what is nearest to it", () => {
  const text = 'schema = 1\n# [login]\n[network]\npublic = [\n  "a.example.com",\n]\n[[service]]\nname = "a"\n[[service]]\nname = "b"\n[scaling]\nscale_to_zero = true\n';
  expect(["network.public[0]", "network.outbound", "service[1].name", "scaling", "login", "service"].map((path) => lineOf(text, path))).toEqual([4, 3, 10, 11, undefined, 7]);
});
