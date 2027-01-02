import { notYetRun, outboundHost, parseAppManifest, type AppManifestV1 } from "@loopfactory/manifest";
import { checkMigrations } from "@loopfactory/migrate";
import { lstat, readdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { CONNECTIONS, look, type Facts } from "./facts.ts";
import { lineOf, readRepo, type Place, type Repo } from "./repo.ts";
import type { Answer, FaultRule, HintRule, Said } from "./rules.ts";

const APP_NAME = /^[a-z](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
/** Names the platform uses itself. */
const TAKEN = new Set(["lf", "source"]);
const RECIPES = ["Containerfile", "Dockerfile"];
/** What makes a directory look like an app that has no `app.toml` yet. */
const LOOKS_LIKE_AN_APP = [...RECIPES, "package.json", "requirements.txt", "pyproject.toml"];

const LINK = "a link; the platform reads files and folders only";

/** An app of a repository: the directory itself, or one in `apps/`. */
export interface AppDir {
  readonly name: string;
  readonly dir: string;
  /** In front of each of its files, seen from the repository: empty or `apps/<name>/`. */
  readonly prefix: string;
}

export interface Found {
  readonly apps: readonly AppDir[];
  /** In `apps/`, and neither a directory nor a file: the platform refuses the whole push. */
  readonly links: readonly string[];
}

/** As the platform finds them: with an `app.toml` at the root that is the app, else each directory in `apps/` is one. */
export async function appsOf(dir: string): Promise<Found> {
  const root: AppDir = { name: basename(resolve(dir)), dir, prefix: "" };
  const here = await readdir(dir);
  if (here.includes("app.toml") || !here.includes("apps") || !(await lstat(join(dir, "apps"))).isDirectory()) return { apps: [root], links: [] };
  const entries = (await readdir(join(dir, "apps"), { withFileTypes: true })).toSorted((a, b) => (a.name < b.name ? -1 : 1));
  const folders = entries.filter((entry) => entry.isDirectory()).map(({ name }) => name);
  const holds = (await Promise.all(folders.map((name) => readdir(join(dir, "apps", name))))).flat();
  // Without any app.toml it is a guess: a recipe at the root speaks for one app, whatever its folder apps/ is for.
  const many = holds.includes("app.toml") || (!here.some((name) => RECIPES.includes(name)) && holds.some((name) => LOOKS_LIKE_AN_APP.includes(name)));
  if (!many) return { apps: [root], links: [] };
  return {
    apps: folders.map((name) => ({ name, dir: join(dir, "apps", name), prefix: `apps/${name}/` })),
    links: entries.filter((entry) => !entry.isDirectory() && !entry.isFile()).map(({ name }) => name),
  };
}

/** Everything that can be said about the apps in a directory without running them. */
export async function check(dir: string): Promise<Answer> {
  const faults: Said<FaultRule>[] = [];
  const hints: Said<HintRule>[] = [];
  const { apps, links } = await appsOf(dir);
  for (const name of links) faults.push({ rule: "app/link", app: name, file: `apps/${name}`, message: LINK });
  for (const app of apps) {
    const say = <Rule extends string>(list: Said<Rule>[]) => (rule: Rule, message: string, { file, line, fix }: Where = {}) => {
      list.push({ rule, app: app.name, ...(file !== undefined && { file: app.prefix + file }), ...(line !== undefined && { line }), message, ...(fix !== undefined && { fix }) });
    };
    const fault = say(faults);
    const hint = say(hints);
    const repo = await readRepo(app.dir);
    const facts = look(repo);
    if (app.prefix !== "" && (!APP_NAME.test(app.name) || TAKEN.has(app.name))) {
      fault("app/name", `an app in apps/ is named after its directory: small letters, digits and -, at most 32, a letter first; not ${[...TAKEN].join(" or ")}`);
    }
    for (const path of repo.links) {
      if (/^(?:app\.toml|Containerfile|Dockerfile|migrations(?:\/.*)?)$/.test(path)) fault("app/link", LINK, { file: path });
    }
    const manifest = checkManifest(repo, fault, hint);
    const isStatic = /^[ \t]*kind[ \t]*=[ \t]*["']static["']/m.test(repo.text("app.toml") ?? "");
    if (!isStatic && !RECIPES.some((name) => repo.names.has(name))) {
      fault("app/recipe", "no Containerfile and no Dockerfile", { fix: "add one in the app's directory: its server listens on 0.0.0.0:8080 and needs no right to write outside /tmp" });
    }
    await checkMigrationFiles(app.dir, repo, fault);
    advise(repo, facts, manifest, isStatic, hint);
  }
  return { ok: faults.length === 0, faults, hints };
}

interface Where {
  readonly file?: string;
  readonly line?: number | undefined;
  readonly fix?: string | undefined;
}
type Say<Rule> = (rule: Rule, message: string, where?: Where) => void;

function checkManifest(repo: Repo, fault: Say<FaultRule>, hint: Say<HintRule>): AppManifestV1 | undefined {
  const file = "app.toml";
  if (repo.links.has(file)) return undefined;
  const text = repo.text(file);
  if (text === undefined) {
    if (repo.names.has(file)) fault("manifest/too-large", "the file is too large to be read", { file });
    else fault("manifest/missing", "no app.toml: with it the app asks the platform for what it needs", { file, fix: "run lf init, or write the one line: schema = 1" });
    return undefined;
  }
  const result = parseAppManifest(text);
  if ("errors" in result) {
    for (const { code, path, message, line } of result.errors) fault(`manifest/${code}`, path === "" ? message : `${path}: ${message}`, { file, line: line ?? lineOf(text, path) });
  } else {
    for (const { code, path, message } of result.warnings) hint(`manifest/${code}`, `${path}: ${message}`, { file, line: lineOf(text, path) });
  }
  for (const { path, runs, message, fix } of notYetRun(text)) {
    // A field that is missing has no line: then the one that asks for it.
    const where = { file, line: lineOf(text, path) ?? lineOf(text, "capabilities.postgres"), fix };
    if (runs === "somewhere") hint("manifest/not-everywhere", `${path}: ${message}`, where);
    else fault(path === "kind" ? "render/static" : "manifest/incompatible", `${path}: ${message}`, where);
  }
  const todo = text.split("\n").findIndex((line) => /^[^#]*["']TODO\b/.test(line));
  if (todo !== -1) hint("manifest/todo", "a reason still says TODO: a person at the platform reads it", { file, line: todo + 1 });
  return "manifest" in result ? result.manifest : undefined;
}

async function checkMigrationFiles(dir: string, repo: Repo, fault: Say<FaultRule>): Promise<void> {
  if (repo.names.has("migrations") && !repo.links.has("migrations")) fault("migrations/file-name", "a file; the platform takes a folder of this name only", { file: "migrations" });
  const files = [...repo.names].filter((name) => name.startsWith("migrations/"));
  // A link may lead to a file that nobody wants read.
  if (files.length === 0 || [...repo.links].some((path) => path.startsWith("migrations/"))) return;
  const folder = files.find((name) => /\.sql\//.test(name));
  if (folder !== undefined) {
    fault("migrations/file-name", "a folder in migrations/; the platform takes files only", { file: folder });
    return;
  }
  for (const { file, line, rule, what, instead } of (await checkMigrations(join(dir, "migrations"))).findings) {
    fault(`migrations/${rule}`, what, { file: `migrations/${file}`, line, fix: instead });
  }
}

/** What stands in the files, or is missing there, and may still be right. */
function advise(repo: Repo, facts: Facts, manifest: AppManifestV1 | undefined, isStatic: boolean, hint: Say<HintRule>): void {
  if (repo.partly) hint("app/partly-read", "more or larger files than this command reads; what stands in the rest is not in this answer");
  if (manifest && !manifest.network?.public?.length) hint("app/address", "no [network] public, so the app has no address that the file names, such as public = ['shop.example.com']. The platform has to approve each one; one it did not approve is left out without an error", { file: "app.toml" });
  const git = repo.names.has(".gitmodules") ? ".gitmodules" : /filter=lfs/.test(repo.text(".gitattributes") ?? "") ? ".gitattributes" : undefined;
  if (git !== undefined) hint("app/git", "the platform fetches no submodules and no LFS files: they arrive empty or as pointers", { file: git });
  if (facts.unreachable.length > 0) hint("app/packages", `the build sees the app's own directory and public registries only, with no login: ${facts.unreachable.join(", ")}`, { file: "package.json" });
  const envFile = [...repo.names].find((name) => /^\.env(?:\.(?!example$|sample$|template$)[^/]+)?$/.test(name) && !ignored(repo.text(".gitignore") ?? "", name));
  if (envFile !== undefined) hint("app/env-file", "not in this directory's .gitignore (this command did not open it). Every secret in a release is refused, and one that was ever pushed has to be replaced", { file: envFile });
  if (facts.pageEnv.size > 0) hint("app/build-env", `put into the page by the build, and the platform's build is given no values: ${list(facts.pageEnv)}. Write them into the code or a committed .env.production; everybody can read them, so never a secret`, place(facts.pageEnv));
  if (facts.supabase) hint("app/supabase", "the data and sign-in stay at Supabase, also with the app here. Use its new key for the page (sb_publishable_…): the old one that begins with eyJ is taken for a secret and refused. To move the tables too, write migrations without auth.uid() and the role authenticated, which do not exist here");
  if (isStatic) return;

  if (!facts.says8080) hint("app/port", "nothing says 8080. The server must listen on 0.0.0.0:8080; the platform does not set PORT and does not read EXPOSE");
  if (facts.localOnly) hint("app/host", "listens on 127.0.0.1, where nothing outside the container reaches it; it must be 0.0.0.0", facts.localOnly);
  if (!facts.health) hint("app/health", "no /healthz found. GET /healthz must answer 200 soon after the start, without asking the database, or the platform starts the app again and again");
  adviseRecipe(repo, facts, hint);
  adviseDatabase(repo, facts, manifest, hint);
  adviseNext(repo, facts, hint);

  if (facts.disk !== undefined) hint("app/disk", `${facts.disk} keeps its data on the disk. Only /tmp can be written, 64 MiB, and it is empty after each start. Use Postgres`);
  if (facts.services.length > 0) hint("app/services", `the platform has no such service, and an app is one process: ${facts.services.join(", ")}`);
  const env = new Map([...facts.env].filter(([name]) => name !== "DATABASE_URL"));
  if (env.size > 0) hint("app/env", `the platform does not set these, and app.toml has no place for values: ${list(env)}. A secret: its name in [secrets], its value from the file of that name in the folder APP_SECRETS_DIR names. Anything else: a default in the code, or ENV in the Containerfile`, place(env));
  const allowed = (manifest?.network?.outbound ?? []).map((entry) => outboundHost(entry));
  const closed = new Map([...facts.hosts].filter(([name]) => !allowed.some(({ host, wildcard }) => (wildcard ? name.endsWith(host.slice(1)) : name === host))));
  if (closed.size > 0) hint("app/outbound", `a guess: hosts in the code that [network] outbound does not name: ${list(closed)}. Name those the server itself calls, all others are closed to it; the platform has to approve each`, place(closed));
}

function adviseRecipe(repo: Repo, { recipe }: Facts, hint: Say<HintRule>): void {
  if (!recipe) return;
  const file = recipe.path;
  if (repo.names.has("Containerfile") && repo.names.has("Dockerfile")) hint("app/build", "the Containerfile is used and the Dockerfile is not", { file: "Dockerfile" });
  const lines = recipe.text.split("\n");
  const last = lines.findLastIndex((line) => /^\s*FROM\s/i.test(line));
  const user = lines.findLastIndex((line, at) => at > last && /^\s*USER\s/i.test(line));
  if (user === -1 || /^\s*USER\s+(?:root|0)\b/i.test(lines[user] ?? "")) {
    hint("app/user", "runs as root here and as user 1000 there, whatever the image says. With USER 1000:1000 at its end you see on your machine what then fails: files only root may read, ports below 1024", { file, line: (user === -1 ? last : user) + 1 });
  }
  for (const [at, line] of lines.entries()) {
    if (/^\s*ARG\s+\w+\s*$/i.test(line) && !/^\s*ARG\s+(?:TARGET|BUILD)(?:PLATFORM|OS|ARCH|VARIANT)\s*$/i.test(line)) hint("app/build", "the platform's build is given no arguments, so this one is empty", { file, line: at + 1 });
    if (/--mount=type=(?:secret|ssh)/.test(line)) hint("app/build", "the platform's build is given no secrets", { file, line: at + 1 });
  }
}

function adviseDatabase(repo: Repo, facts: Facts, manifest: AppManifestV1 | undefined, hint: Say<HintRule>): void {
  const asked = manifest?.capabilities?.postgres === true;
  const url = facts.env.get("DATABASE_URL");
  if (manifest && !asked && (facts.postgres !== undefined || url)) {
    hint("app/postgres", `${facts.postgres === undefined ? "the code reads DATABASE_URL" : `uses ${facts.postgres}`}, and app.toml does not ask for a database: [capabilities] postgres = true`, url ?? { file: "app.toml" });
  }
  if (asked && manifest?.postgres?.password_file !== undefined && !facts.readsPasswordFile) {
    hint("app/password-file", "password_file says that the code reads the file DATABASE_PASSWORD_FILE names for each new connection; the code does not mention it", { file: "app.toml", line: lineOf(repo.text("app.toml") ?? "", "postgres.password_file") });
  }
  if (facts.passwordUnused) hint("app/password-file", "connectionString and password together: pg takes the password out of the URL, an empty one here, and never asks the function. Give host, port, user and database one by one", facts.passwordUnused);
  if (facts.oneLine) hint("app/password-file", "takes one password from the file. It may hold two lines, and the second is the right one after a change: try it when the first is refused", facts.oneLine);
  if (facts.connections) hint("app/connections", `a pool of more than ${CONNECTIONS}: an app has ${CONNECTIONS} connections, all its copies together, and what comes on top waits for a free one`, facts.connections);
  const tool = [...repo.names].find((name) => /^(?:alembic|prisma\/migrations|drizzle|supabase\/migrations|db\/migrate|knex)\/.*\.(?:sql|[jt]s|py|rb)$|\/migrations\/\d{4}_\w+\.py$/.test(name));
  const where = facts.table ?? (tool === undefined ? undefined : { file: tool });
  if (where && (asked || facts.postgres !== undefined)) {
    hint("app/tables", "the app may read and write rows and not make tables. Put the SQL into migrations/0001_<name>.sql, 0002_… without a gap; the platform runs them before the new version starts", where);
  }
}

function adviseNext(repo: Repo, facts: Facts, hint: Say<HintRule>): void {
  if (!facts.packages.has("next")) return;
  const file = [...repo.names].find((name) => /^next\.config\.[cm]?[jt]s$/.test(name));
  const config = file === undefined ? "" : (repo.text(file) ?? "");
  const recipe = facts.recipe?.text ?? "";
  const starts = recipe.replaceAll(/^[ \t]*ENV\s(?:.*\\\r?\n)*.*$/gim, "");
  const missing = [
    ...(/output\s*:\s*["']standalone["']/.test(config) ? [] : ['output: "standalone" in next.config, and the image starts its server.js']),
    ...(/unoptimized\s*:\s*true/.test(config) ? [] : ["images: { unoptimized: true } in next.config: the folder it writes them to is read-only"]),
    ...(/HOSTNAME[= ]"?0\.0\.0\.0/.test(`${starts}\n${repo.text("package.json") ?? ""}`) ? [] : ["HOSTNAME=0.0.0.0 in the start command, as ENV does not hold: in the cluster it holds the container's name, and Next listens there"]),
    ...(!/\.next\/standalone/.test(recipe) || /\.next\/static|COPY\s.*\s\S*\.next\/?\s/.test(recipe) ? [] : ["COPY of .next/static beside .next/standalone in the recipe: without it the page has no styles and no code"]),
    ...(!/COPY\s.*\/public\b/.test(recipe) || /mkdir[^\n]*public/.test(recipe) || [...repo.names].some((name) => name.startsWith("public/")) ? [] : ["a folder public/, which the recipe copies and the repository does not have"]),
    ...(facts.postgres === undefined || repo.code.some(({ text }) => /force-dynamic|connection\(\)/.test(text)) ? [] : ['export const dynamic = "force-dynamic" on each page that asks the database: the build has none']),
  ];
  if (missing.length > 0) hint("app/next", `Next.js needs ${missing.join("; ")}`, file === undefined ? {} : { file });
}

const list = (found: ReadonlyMap<string, Place>): string => [...found.keys()].join(", ");
const place = (found: ReadonlyMap<string, Place>): Place | undefined => found.values().next().value;
/** The usual ways to write it; another way gives a hint too many, never a fault. */
const ignored = (gitignore: string, name: string): boolean =>
  gitignore.split("\n").map((line) => line.trim().replace(/^(?:\*\*)?\//, "")).some((line) => line === name || line === ".env*" || (line === ".env.*" && name !== ".env") || (line === "*.local" && name.endsWith(".local")) || (line === ".env*.local" && name.endsWith(".local")) || (line === "*.env" && name === ".env"));

/** What no file shows: said once, by `lf init`. */
export const NOT_SEEN = [
  "only /tmp can be written, 64 MiB, empty after each start",
  "256 MiB of memory and half a processor",
  "an answer that takes very long is cut off, a long stream too",
  "a database has three connections for each app, each lent for one transaction: no LISTEN, no SET for a session",
  "the platform also refuses an image with a secret, a critical known hole or a forbidden licence in it",
] as const;
