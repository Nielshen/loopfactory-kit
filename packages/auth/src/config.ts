/** What the module must know, from the environment. A wrong or missing value stops the app at start. */

const MINUTE = 60_000;
/** The longest a session may last. An app may only shorten both. */
export const MAX_IDLE_MINUTES = 60;
export const MAX_ABSOLUTE_MINUTES = 12 * 60;

const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** For development: browsers take `Secure` cookies on localhost without TLS. */
const LOCAL_HOST = /^localhost(?::[1-9][0-9]{0,4})?$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._@:/-]{0,254}$/;

export interface AuthConfig {
  /** The issuer's address, exactly as its tokens name it in `iss`. */
  readonly issuer: string;
  readonly clientId: string;
  /** The client's private key as a file, read again at each sign-in. */
  readonly keyFile: string;
  /** The hosts the app answers on. A sign-in works on these and no other. */
  readonly hosts: readonly string[];
  /** Whose users come in; without it, every user of the issuer does. */
  readonly members?: Members;
  readonly idleMs: number;
  readonly absoluteMs: number;
}

/** Zitadel's terms: users of this organisation who hold a role in this project. */
export interface Members {
  readonly project: string;
  readonly organisation: string;
}

export interface Lifetimes {
  readonly idleMinutes?: number;
  readonly absoluteMinutes?: number;
}

export function authConfigFromEnv(env: Readonly<Record<string, string | undefined>> = process.env, lifetimes: Lifetimes = {}): AuthConfig {
  const read = (name: string) => {
    const value = env[name]?.trim();
    return value === undefined || value === "" ? undefined : value;
  };
  const needed = (name: string) => {
    const value = read(name);
    if (value === undefined) throw new Error(`${name} is not set`);
    return value;
  };
  const issuer = needed("OIDC_ISSUER");
  if (!isSafeUrl(issuer) || /[?#]/.test(issuer)) throw new Error("OIDC_ISSUER must be an https address without a query");
  const members = membersFrom(read("OIDC_PROJECT"), read("OIDC_ORGANISATION"), read("OIDC_ANY_USER"));
  return {
    issuer,
    clientId: id("OIDC_CLIENT_ID", needed("OIDC_CLIENT_ID")),
    keyFile: needed("OIDC_CLIENT_KEY_FILE"),
    // The platform sets the second for every app.
    hosts: hostsFrom(read("AUTH_HOSTS") ?? read("LF_PUBLIC_HOSTS")),
    ...(members === undefined ? {} : { members }),
    idleMs: minutes("idleMinutes", lifetimes.idleMinutes, MAX_IDLE_MINUTES),
    absoluteMs: minutes("absoluteMinutes", lifetimes.absoluteMinutes, MAX_ABSOLUTE_MINUTES),
  };
}

/** `https`, or `http` to this machine: for development and tests. */
export function isSafeUrl(value: string): boolean {
  const url = URL.parse(value);
  if (url === null || url.username !== "" || url.password !== "") return false;
  return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
}

/** The one origin of a configured host. */
export function originOf(host: string): string {
  return `${LOCAL_HOST.test(host) ? "http" : "https"}://${host}`;
}

/** Forgetting who may come in must not let everybody in, so that has a word of its own. */
function membersFrom(project: string | undefined, organisation: string | undefined, anyUser: string | undefined): Members | undefined {
  if (anyUser !== undefined && anyUser !== "true" && anyUser !== "false") throw new Error("OIDC_ANY_USER is true or false");
  if (project !== undefined && organisation !== undefined) {
    if (anyUser === "true") throw new Error("OIDC_ANY_USER does not go with OIDC_PROJECT and OIDC_ORGANISATION");
    return { project: id("OIDC_PROJECT", project), organisation: id("OIDC_ORGANISATION", organisation) };
  }
  if (project !== undefined || organisation !== undefined) throw new Error("OIDC_PROJECT and OIDC_ORGANISATION go together");
  if (anyUser !== "true") {
    throw new Error("OIDC_PROJECT and OIDC_ORGANISATION say whose users come in; to let in every user of the issuer, set OIDC_ANY_USER=true");
  }
  return undefined;
}

function hostsFrom(list = ""): string[] {
  const hosts = list.split(",").map((host) => host.trim()).filter((host) => host !== "");
  if (hosts.length === 0) throw new Error("AUTH_HOSTS names no host the app answers on");
  for (const host of hosts) {
    if (!HOST.test(host) && !LOCAL_HOST.test(host)) throw new Error(`AUTH_HOSTS: ${JSON.stringify(host)} is not a host name`);
  }
  return hosts;
}

function id(name: string, value: string): string {
  if (!ID.test(value)) throw new Error(`${name} is not an id`);
  return value;
}

function minutes(name: string, value: number | undefined, max: number): number {
  if (value === undefined) return max * MINUTE;
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`${name} is a whole number from 1 to ${max}`);
  return value * MINUTE;
}
