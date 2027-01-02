import { parse as parseToml } from "smol-toml";

/** The most public hosts one app that is not a static site can ask for. */
export const MAX_PUBLIC_HOSTS = 16;

/** A file's tables as they stand there, valid or not. */
type Doc = Readonly<Record<string, unknown>>;

/** Something a valid `app.toml` can say and the platform does not run, or not everywhere. */
export interface NotYetRun {
  /** The field or table it is about, such as `capabilities.blobstore`. */
  readonly path: string;
  /** `nowhere`: a release that asks for it is refused. `somewhere`: that depends on the environment. */
  readonly runs: "nowhere" | "somewhere";
  readonly message: string;
  readonly fix?: string;
  /** The shortest file that asks for it, for a test that compares this list with what the platform refuses. */
  readonly example: string;
  asked(doc: Doc): boolean;
}

/**
 * What the schema allows and the platform does not run yet. The one list of it:
 * the check before a push reads it, and the platform compares it with what it
 * refuses. An entry goes when the platform runs what it names.
 */
export const NOT_YET_RUN: readonly NotYetRun[] = [
  {
    path: "kind",
    runs: "nowhere",
    message: "static sites are not released yet",
    fix: 'until then set kind = "service", remove [static], and serve the built files with a small web server in a container',
    example: 'schema = 1\nkind = "static"\n',
    asked: ({ kind }) => kind === "static",
  },
  {
    path: "login",
    runs: "nowhere",
    message: "not available yet",
    fix: "remove [login] and what needs it",
    example: 'schema = 1\n[capabilities]\npostgres = true\n[postgres]\npassword_file = 2\n[login]\nusers = "team"\n',
    asked: ({ login }) => login !== undefined,
  },
  {
    path: "scaling",
    runs: "nowhere",
    message: "not available yet; every app has one replica that stays awake",
    fix: "remove [scaling]",
    example: "schema = 1\n[scaling]\nscale_to_zero = true\n",
    asked: ({ scaling }) => scaling !== undefined,
  },
  {
    path: "capabilities.blobstore",
    runs: "nowhere",
    message: "no storage yet",
    fix: "remove capabilities.blobstore",
    example: "schema = 1\n[capabilities]\nblobstore = true\n",
    asked: ({ capabilities }) => field(capabilities, "blobstore") === true,
  },
  {
    path: "service",
    runs: "nowhere",
    message: "an app is one service for now",
    fix: "remove [[service]] and make it an app of its own",
    example: 'schema = 1\n[[service]]\nname = "pdf"\nruntime = "native"\n',
    asked: ({ service }) => Array.isArray(service) && service.length > 0,
  },
  {
    path: "network.public",
    runs: "nowhere",
    message: `an app can ask for ${MAX_PUBLIC_HOSTS} public hosts at most`,
    example: `schema = 1\n[network]\npublic = [${Array.from({ length: MAX_PUBLIC_HOSTS + 1 }, (_, at) => `"h${at}.example.com"`).join(", ")}]\n`,
    asked: ({ kind, network }) => {
      const hosts = field(network, "public");
      return kind !== "static" && Array.isArray(hosts) && new Set(hosts).size > MAX_PUBLIC_HOSTS;
    },
  },
  {
    path: "postgres.password_file",
    runs: "nowhere",
    message: "missing: DATABASE_URL has no password. It is in the file DATABASE_PASSWORD_FILE names, line 1 the one now, line 2, if there is one, the next",
    fix: "read that file for each new connection and try the other line after a refusal; then, and only then, set password_file = 2 in [postgres]",
    example: "schema = 1\n[capabilities]\npostgres = true\n",
    asked: ({ capabilities, postgres }) => field(capabilities, "postgres") === true && field(postgres, "password_file") === undefined,
  },
  {
    path: "secrets",
    runs: "somewhere",
    message: "not available in every environment yet, and a person at the platform has to open each new one",
    example: 'schema = 1\n[secrets]\nmail-key = "send mail through the provider"\n',
    asked: ({ secrets }) => secrets !== undefined,
  },
];

/** Those of `NOT_YET_RUN` a file asks for, also when the schema finds other errors in it. None for invalid TOML. */
export function notYetRun(text: string): NotYetRun[] {
  let doc: Doc;
  try {
    doc = parseToml(text, { integersAsBigInt: true, maxDepth: 8 });
  } catch {
    return [];
  }
  return NOT_YET_RUN.filter((entry) => entry.asked(doc));
}

const field = (table: unknown, name: string): unknown => (typeof table === "object" && table !== null ? (table as Doc)[name] : undefined);
