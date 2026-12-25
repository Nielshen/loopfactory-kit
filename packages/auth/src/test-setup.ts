/** Shared by this package's tests: an app with sign-in, its database, an issuer, and a browser with cookies and tabs. */
import { afterAll, beforeAll, beforeEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { START_MS } from "../../../templates/bun-app/src/kit/testing.ts";
import { type AuthConfig, type AuthEvent, type AuthOptions, createAuth } from "./index.ts";
import { FakeIssuer, type FakeUser } from "./testing/index.ts";

export const HOST = "hub.example.com";
export const ORIGIN = `https://${HOST}`;
export const MEMBERS = { project: "project-1", organisation: "org-1" };
export const MINUTE = 60_000;

/** A user of our organisation with the roles, in Zitadel's claims. */
export function member(sub: string, roles: readonly string[] = ["member"], organisation = MEMBERS.organisation, project = MEMBERS.project): FakeUser {
  return {
    sub,
    name: `Name of ${sub}`,
    claims: {
      "urn:zitadel:iam:user:resourceowner:id": organisation,
      [`urn:zitadel:iam:org:project:${project}:roles`]: Object.fromEntries(roles.map((role) => [role, { [organisation]: "org.example.com" }])),
    },
  };
}

export const alice = member("alice");

const database = new PGlite();
const schema = Bun.file(new URL("../migrations/0001_auth.sql", import.meta.url)).text();
let migrated: Promise<unknown> | undefined;
let directory = "";

/** Each test file calls this once: an empty database for every test, and a place for the key files. */
export function prepare(): void {
  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "auth-test-"));
    await (migrated ??= schema.then((sql) => database.exec(sql)));
  }, START_MS);
  beforeEach(async () => {
    await database.exec("TRUNCATE auth_sign_ins, auth_sessions");
  });
  afterAll(() => rmSync(directory, { recursive: true, force: true }));
}

let apps = 0;

export type World = ReturnType<typeof setup>;

/** Time stands still until `later` moves it, for the app and the issuer alike. */
export function setup(config: Partial<AuthConfig> = {}, options: Partial<AuthOptions> = {}) {
  let time = Date.UTC(2026, 0, 2, 3, 4, 5);
  const now = () => time;
  const issuer = new FakeIssuer({ redirectUris: [`${ORIGIN}/auth/callback`, "https://www.example.com/auth/callback"], now });
  const keyFile = join(directory, `client-${(apps += 1)}.json`);
  writeFileSync(keyFile, issuer.newClientKey());
  const events: AuthEvent[] = [];
  const full: AuthConfig = {
    issuer: issuer.issuer,
    clientId: issuer.clientId,
    keyFile,
    hosts: [HOST, "www.example.com"],
    members: MEMBERS,
    idleMs: 60 * MINUTE,
    absoluteMs: 720 * MINUTE,
    ...config,
  };
  const auth = createAuth({ config: full, sql: database, fetch: issuer.fetch, now, onEvent: (event) => events.push(event), ...options });
  return {
    auth,
    issuer,
    events,
    keyFile,
    database,
    config: full,
    now,
    later: (ms: number) => {
      time += ms;
    },
    reasons: () => events.flatMap((event) => ("reason" in event ? [event.reason] : [])),
    count: async (table: "auth_sessions" | "auth_sign_ins") => (await database.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.n,
  };
}

/** A browser: one cookie jar, whatever number of tabs. Its requests carry what a real one adds. */
export class Browser {
  readonly cookies = new Map<string, string>();

  constructor(
    private readonly world: World,
    readonly origin = ORIGIN,
  ) {}

  request(path: string, init: { method?: string; headers?: Record<string, string> } = {}): Request {
    const cookies = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    return new Request(new URL(path, this.origin), { method: init.method ?? "GET", headers: { ...(cookies === "" ? {} : { cookie: cookies }), ...init.headers } });
  }

  async open(path: string, init?: { method?: string; headers?: Record<string, string> }): Promise<Response> {
    const response = await this.world.auth.handle(this.request(path, init));
    if (response === undefined) throw new Error(`the module does not answer ${path}`);
    for (const line of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = line.split("; ");
      const at = pair.indexOf("=");
      if (attributes.includes("Max-Age=0")) this.cookies.delete(pair.slice(0, at));
      else this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  }

  /** A tab opens the login; answers the issuer's address it is sent to. */
  async start(path = "/auth/login"): Promise<string> {
    const response = await this.open(path);
    if (response.status !== 303) throw new Error(`the login answers ${response.status}`);
    return response.headers.get("location") ?? "";
  }

  /** The whole way, with the user signing in at the issuer. */
  async signIn(user: FakeUser = alice, path?: string): Promise<Response> {
    return this.open(this.world.issuer.signIn(await this.start(path), user));
  }

  /** A request of one of the app's own pages that changes something. */
  post(path: string, headers: Record<string, string> = {}): Request {
    return this.request(path, { method: "POST", headers: { origin: this.origin, "sec-fetch-site": "same-origin", ...headers } });
  }

  session() {
    return this.world.auth.session(this.request("/api/items"));
  }
}

/** The error a promise fails with. */
export async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("it did not fail");
}
