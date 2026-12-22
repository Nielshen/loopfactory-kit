/**
 * Outgoing HTTP. The platform lets an app reach only the hosts under
 * `[network] outbound` in app.toml and drops the rest without an answer. This
 * client knows the same list, so a host that is missing there is an error with
 * a reason, at once, and nothing waits or grows without a limit.
 */

export type OutboundReason = "not_allowed" | "redirect" | "timeout" | "too_large" | "unreachable";

export class OutboundError extends Error {
  override readonly name = "OutboundError";
  constructor(
    readonly reason: OutboundReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export interface HttpInit extends Pick<RequestInit, "method" | "headers" | "body" | "signal"> {
  /** For the whole exchange, the body included; default 10 s. */
  readonly timeoutMs?: number;
  /** Of the body, decompressed; default 1 MiB. */
  readonly maxBytes?: number;
}

/** Like `fetch`, but the answer is read completely before it returns. */
export type Http = (url: string | URL, init?: HttpInit) => Promise<Response>;

const DEFAULTS = { timeoutMs: 10_000, maxBytes: 1024 * 1024 };
const MAX_REDIRECTS = 3;
const LOCAL = /^(localhost|127\.0\.0\.1)$/;

/** The `outbound` list of an `app.toml`. */
export function outboundHosts(appToml: string): string[] {
  const { network } = Bun.TOML.parse(appToml) as { network?: { outbound?: unknown } };
  return Array.isArray(network?.outbound) ? network.outbound.filter((entry) => typeof entry === "string") : [];
}

export function createHttp(outbound: readonly string[]): Http {
  const check = (url: URL) => {
    if (url.username !== "" || url.password !== "") {
      throw new OutboundError("not_allowed", "credentials belong in a header, not in the URL");
    }
    if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL.test(url.hostname))) {
      throw new OutboundError("not_allowed", `${url.protocol}//${url.host}: only https:// is allowed`);
    }
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    if (!outbound.some((entry) => matches(entry, url.hostname, port))) {
      const entry = port === "443" ? url.hostname : `${url.hostname}:${port}`;
      throw new OutboundError("not_allowed", `${entry} is not in app.toml. Add it: [network] outbound = ["${entry}"]`);
    }
  };

  return async (target, { timeoutMs = DEFAULTS.timeoutMs, maxBytes = DEFAULTS.maxBytes, signal, method = "GET", headers, body } = {}) => {
    // Field by field: Bun's `proxy`, `unix` and `tls` would lead past the host list.
    const init = { method, ...(headers === undefined ? {} : { headers }), ...(body === undefined ? {} : { body }) };
    let url = new URL(target);
    const limit = AbortSignal.timeout(timeoutMs);
    const signals = signal ? AbortSignal.any([limit, signal]) : limit;
    try {
      for (let hops = 0; ; hops += 1) {
        check(url);
        const response = await fetch(url, { ...init, redirect: "manual", signal: signals });
        const location = response.headers.get("location");
        if (response.status < 300 || response.status > 399 || location === null) {
          return await complete(response, url, maxBytes);
        }
        await response.body?.cancel();
        const next = new URL(location, url);
        if (next.origin !== url.origin || !/^(get|head)$/i.test(method) || hops === MAX_REDIRECTS) {
          throw new OutboundError("redirect", `${method} ${url.origin} answered with a redirect to ${next.origin}, which is not followed`);
        }
        url = next;
      }
    } catch (error) {
      if (error instanceof OutboundError || signal?.aborted) throw error;
      if (limit.aborted) {
        throw new OutboundError(
          "timeout",
          `${url.host} gave no complete answer within ${timeoutMs} ms. If no request ever reaches it, the platform has not approved the host for this app yet.`,
          { cause: error },
        );
      }
      throw new OutboundError("unreachable", `${url.host} cannot be reached`, { cause: error });
    }
  };
}

/** `host` means port 443, `host:port` that port; `*.example.org` is one level below, as in app.toml. */
function matches(entry: string, hostname: string, port: string): boolean {
  const [host = "", entryPort = "443"] = entry.split(":");
  if (entryPort !== port) return false;
  if (!host.startsWith("*.")) return host === hostname;
  return hostname.endsWith(host.slice(1)) && !hostname.slice(0, 1 - host.length).includes(".");
}

async function complete(response: Response, url: URL, maxBytes: number): Promise<Response> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop with an error cancels the download.
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new OutboundError("too_large", `${url.host} answered with more than ${maxBytes} bytes`);
    chunks.push(chunk);
  }
  const headers = new Headers(response.headers);
  // They describe the bytes on the wire, not these.
  headers.delete("content-encoding");
  headers.delete("content-length");
  const empty = size === 0 || [204, 205, 304].includes(response.status);
  return new Response(empty ? null : Buffer.concat(chunks), { status: response.status, statusText: response.statusText, headers });
}
