/**
 * A scan that keeps real places out of the public fixtures: every host
 * name, URL and e-mail address must be under a name reserved for
 * documentation and tests (RFC 2606, RFC 6761), every IPv4 address in a
 * documentation range (RFC 5737), and no text may contain a name from
 * the deny list. The deny list is passed in, never committed: a private
 * consumer (the platform's CI) supplies its own tenant and host names
 * through `LF_FIXTURE_DENY`.
 */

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

/** Top-level domains that are in real use and likely in a leaked name. */
const REAL_TLDS =
  "com|net|org|de|io|dev|app|cloud|eu|ch|at|co|ai|xyz|info|me|tech|systems|services|uk|us|fr|nl|it|es|se|dk|no|fi|pl|cz|be|lu|li|online|site|host|page|run|sh|gg";
const BARE_HOST = new RegExp(String.raw`\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:${REAL_TLDS})\b`, "gi");
const URL_LIKE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>\\]+/gi;
const EMAIL = /[a-z0-9._%+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;

/** Every finding in a text, such as a fixture file's content. */
export function scanText(text: string, denied: readonly string[] = []): ScanFinding[] {
  const findings: ScanFinding[] = [];
  for (const [match] of text.matchAll(URL_LIKE)) {
    let host = "";
    try {
      host = new URL(match).hostname;
    } catch {
      findings.push({ match, reason: "a URL that does not parse" });
      continue;
    }
    if (!isReservedHost(host)) findings.push({ match, reason: "a URL outside the reserved names" });
  }
  for (const [match, host] of text.matchAll(EMAIL)) {
    if (host !== undefined && !isReservedHost(host)) findings.push({ match, reason: "an e-mail address outside the reserved names" });
  }
  for (const [match] of text.matchAll(BARE_HOST)) {
    if (!isReservedHost(match)) findings.push({ match, reason: "a host name under a real top-level domain" });
  }
  for (const [match] of text.matchAll(IPV4)) {
    if (!isDocumentationIPv4(match)) findings.push({ match, reason: "an IPv4 address outside the documentation ranges" });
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
