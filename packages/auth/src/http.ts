/** Cookies, hosts, the origin check and the few pages of the sign-in. */
import { originOf } from "./config.ts";
import { isToken } from "./token.ts";

/** `__Host-`: set by exactly this host over TLS, so no neighbour under the same domain can plant one. */
export const SESSION_COOKIE = "__Host-session";
/** Marks the browser that starts a sign-in. One for all its tabs. */
export const BROWSER_COOKIE = "__Host-sign-in";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const MAX_RETURN_TO = 2048;

/** The configured host this request came to. The header only chooses among those we know. */
export function hostOf(request: Request, hosts: readonly string[]): string | undefined {
  const asked = URL.parse(request.url)?.host;
  return hosts.find((host) => host === asked);
}

/** Can change something, or opens a WebSocket, which is a GET. */
export const isUnsafe = ({ method, headers }: Request) => !SAFE_METHODS.has(method) || headers.has("upgrade");

/**
 * Whether a page of the app sent this, as the browser says. The cookie comes
 * along from every page under the same domain, another customer's too:
 * `SameSite` stops none of those. Only the `Origin` of the very host the request
 * came to is ours.
 */
export function isFromOwnPage({ headers }: Request, host: string | undefined): boolean {
  const site = headers.get("sec-fetch-site");
  return host !== undefined && headers.get("origin") === originOf(host) && (site === null || site === "same-origin");
}

/**
 * The cookie's value, if it has our form and the name stands there once. Only
 * space and tab belong between two cookies (RFC 6265). Any other sign is part of
 * the name, and a name with one is another cookie: so not `trim`, which takes
 * every kind of space.
 */
export function cookie(request: Request, name: string): string | undefined {
  const pairs = (request.headers.get("cookie") ?? "").split(";").map((pair) => pair.replace(/^[ \t]+/, ""));
  const [own, ...more] = pairs.filter((pair) => pair.startsWith(`${name}=`));
  if (own === undefined || more.length > 0) return undefined;
  // Blanks at the end only behind a whole value: looked for anywhere, a long run of them costs its length squared.
  const value = /^([A-Za-z0-9_-]{43})[ \t]*$/.exec(own.slice(name.length + 1))?.[1];
  return isToken(value) ? value : undefined;
}

export function setCookie(name: string, value: string, maxAgeMs: number): string {
  return `${name}=${value}; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; Secure; SameSite=Lax`;
}

/** A path of this app, or `/`: never an address that leads elsewhere. */
export function localPath(value: string | null, origin: string): string {
  if (value === null || value.length > MAX_RETURN_TO || !value.startsWith("/")) return "/";
  const url = URL.parse(value, origin);
  // `//host`, `/\host` and a tab in between all leave the origin here, as they would in a browser.
  if (url === null || url.origin !== origin || url.pathname.startsWith("//") || url.pathname.startsWith("/auth/")) return "/";
  return url.pathname + url.search + url.hash;
}

export function redirect(location: string, cookies: readonly string[] = []): Response {
  const headers = new Headers({ location, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  for (const each of cookies) headers.append("set-cookie", each);
  return new Response(null, { status: 303, headers });
}

/** A page of one sentence and one link. With `at once` the browser follows the link by itself. */
export function page(status: number, sentence: string, link?: { href: string; text: string; atOnce?: boolean }, headers: Readonly<Record<string, string>> = {}): Response {
  const href = link && escape(link.href);
  const refresh = link?.atOnce ? `<meta http-equiv="refresh" content="0;url=${href}">` : "";
  const anchor = link ? `<p><a href="${href}">${escape(link.text)}</a></p>` : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">${refresh}<title>Sign-in</title></head><body><p>${escape(sentence)}</p>${anchor}</body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

const ENTITIES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value: string) => value.replace(/[&<>"']/g, (sign) => ENTITIES[sign] ?? sign);
