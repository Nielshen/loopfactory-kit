/**
 * A scan that keeps real places out of the public fixtures: every URL,
 * e-mail address and dotted name that looks like a host must be under a
 * name reserved for documentation and tests (RFC 2606, RFC 6761), every
 * IPv4 address in a documentation range (RFC 5737), every IPv6 address
 * in 2001:db8::/32 (RFC 3849), and no text may contain a name from the
 * deny list. A dotted token counts as a host when its last label is a
 * word, so `.internal`, `.local`, `.svc` and unlisted top-level names are
 * caught too; op ids, action ids, subject templates and file names are
 * exempt. The deny list is passed in, never committed: a private
 * consumer (the platform's CI) supplies its own tenant and host names
 * through `LF_FIXTURE_DENY`.
 */

import { OPS, OP_IDS, PERMISSION_ROWS } from "./ops.ts";

export interface ScanFinding {
  match: string;
  reason: string;
}

const RESERVED_SUFFIXES = [".test", ".example", ".invalid", ".localhost"];
const RESERVED_DOMAINS = ["example.com", "example.net", "example.org"];

/** True for `localhost`, the reserved top-level names and `example.{com,net,org}`. */
export function isReservedHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (h === "localhost") return true;
  if (RESERVED_SUFFIXES.some((suffix) => h.endsWith(suffix) || h === suffix.slice(1))) return true;
  return RESERVED_DOMAINS.some((domain) => h === domain || h.endsWith(`.${domain}`));
}

/** RFC 5737's documentation ranges. */
function isDocumentationIPv4(ip: string): boolean {
  return /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$/.test(ip);
}

/**
 * Dotted tokens that are not host names: op and action ids, op names,
 * subject templates and file names. Every other dotted token whose last
 * label is a word counts as a host name.
 */
const NOT_HOSTS = new Set<string>([
  ...OP_IDS,
  ...OPS.map((spec) => spec.op),
  ...PERMISSION_ROWS.map((row) => row.id),
]);
const NOT_HOST_PATTERNS = [/^lf\.cap$/i, /\.(json|ts|md)$/i];

function isHostLike(token: string): boolean {
  if (NOT_HOSTS.has(token) || NOT_HOST_PATTERNS.some((re) => re.test(token))) return false;
  const last = token.slice(token.lastIndexOf(".") + 1);
  return /^[a-z]{2,63}$/i.test(last);
}

const DOTTED = /(?<![\w.@-])[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?![\w-]|\.[a-z0-9])/gi;
const URL_LIKE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>\\]+/gi;
const EMAIL = /[a-z0-9._%+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;
/** Candidates only; a match counts when it parses as an IPv6 address. */
const IPV6 = /(?<![\w:.])(?:[0-9a-f]{0,4}:){2,7}(?:[0-9a-f]{0,4}|\d{1,3}(?:\.\d{1,3}){3})(?![\w:.])/gi;

/** The address in canonical form, or undefined when it is not IPv6. */
function ipv6(candidate: string): string | undefined {
  if (!/[0-9a-f]/i.test(candidate)) return undefined;
  try {
    return new URL(`http://[${candidate}]/`).hostname.slice(1, -1);
  } catch {
    return undefined;
  }
}

/** RFC 3849's documentation prefix, 2001:db8::/32. */
function isDocumentationIPv6(canonical: string): boolean {
  return /^2001:db8(:|$)/i.test(canonical);
}

/** Every finding in a text, such as a fixture file's content. */
export function scanText(text: string, denied: readonly string[] = []): ScanFinding[] {
  const findings: ScanFinding[] = [];
  const inUrls = new Set<string>();
  for (const [match] of text.matchAll(URL_LIKE)) {
    let host = "";
    try {
      host = new URL(match).hostname;
    } catch {
      findings.push({ match, reason: "a URL that does not parse" });
      continue;
    }
    inUrls.add(host.toLowerCase());
    // An address as the host is left to the IPv4 and IPv6 checks below.
    if (host.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) continue;
    if (!isReservedHost(host)) findings.push({ match, reason: "a URL outside the reserved names" });
  }
  for (const [match, host] of text.matchAll(EMAIL)) {
    if (host === undefined) continue;
    inUrls.add(host.toLowerCase());
    if (!isReservedHost(host)) findings.push({ match, reason: "an e-mail address outside the reserved names" });
  }
  for (const [match] of text.matchAll(DOTTED)) {
    if (inUrls.has(match.toLowerCase()) || !isHostLike(match) || isReservedHost(match)) continue;
    findings.push({ match, reason: "a host name outside the reserved names" });
  }
  for (const [match] of text.matchAll(IPV4)) {
    if (!isDocumentationIPv4(match)) findings.push({ match, reason: "an IPv4 address outside the documentation ranges" });
  }
  for (const [match] of text.matchAll(IPV6)) {
    const canonical = ipv6(match);
    if (canonical !== undefined && !isDocumentationIPv6(canonical)) findings.push({ match, reason: "an IPv6 address outside 2001:db8::/32" });
  }
  const lower = text.toLowerCase();
  for (const name of denied) {
    const needle = name.trim().toLowerCase();
    if (needle !== "" && lower.includes(needle)) findings.push({ match: name, reason: "a denied name" });
  }
  return findings;
}

/** The deny list from `LF_FIXTURE_DENY`, comma-separated; empty when unset. */
export function deniedFromEnv(env: Record<string, string | undefined> = process.env): string[] {
  return (env.LF_FIXTURE_DENY ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
}
