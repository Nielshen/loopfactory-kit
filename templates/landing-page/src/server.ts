import { fileURLToPath } from "node:url";
import { type Brand, brand, robotsHeader } from "./brand.ts";
import { loadWeb, type Web } from "./kit/web.ts";

/** Below the platform's own patience, so the open answers end before the pod is killed. */
const DRAIN_MS = 10_000;

/**
 * The built pages, as the server reads them at its start. The build does the
 * same at its end, so it finds first what the server would refuse.
 */
export async function loadPages(folder: string | URL, who: Brand = brand): Promise<Web> {
  const dir = folder instanceof URL ? fileURLToPath(folder) : folder;
  // Of the dot names only these are public. Without the folder, loadWeb says why the start ends.
  const known = await Array.fromAsync(new Bun.Glob(".well-known/**/*").scan({ cwd: dir, dot: true })).catch(() => []);
  const include = known.filter((path) => !/\.(?:br|gz)$/.test(path)).map((path) => `/${path}`);
  return loadWeb({ dir, immutable: ["/assets/"], include, headers: robotsHeader(who) });
}

/** The pages, and `/healthz` for the platform's probes. */
export function createApp(web: Web, who: Brand = brand): (request: Request) => Response {
  const text = (body: string, status: number, headers: Record<string, string> = {}) => plain(body, status, { ...robotsHeader(who), ...headers });
  return (request) => {
    const isRead = request.method === "GET" || request.method === "HEAD";
    if (!isRead) return text("method not allowed", 405, { allow: "GET, HEAD" });
    if (URL.parse(request.url)?.pathname === "/healthz") return text("ok", 200);
    // `/404.html` answers for what is missing, except below `/api` and `/auth`.
    return web.handle(request) ?? text("not found", 404);
  };
}

function plain(body: string, status: number, headers: Record<string, string>): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers } });
}

export function parsePort(raw: string | undefined): number {
  const port = raw === undefined || raw.trim() === "" ? 8080 : Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error(`invalid PORT ${JSON.stringify(raw)}: expected an integer from 1 to 65535`);
  return port;
}

async function main(): Promise<void> {
  let server: Bun.Server<undefined> | undefined;
  const stop = async () => {
    setTimeout(() => process.exit(1), DRAIN_MS);
    await server?.stop();
    process.exit(0);
  };
  // Before the first wait: a stop during the start ends the process at once.
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void stop());

  const port = parsePort(process.env["PORT"]);
  const web = await loadPages(new URL("../dist", import.meta.url));
  if (web.leftOut.length > 0) console.log(`web files: not served: ${web.leftOut.join(", ")}`);
  // `development: false`: never Bun's page with the source of an error. Nobody sends a body here.
  server = Bun.serve({ port, hostname: "0.0.0.0", fetch: createApp(web), development: false, maxRequestBodySize: 1024 });
  console.log(`landing-page listening on http://${server.hostname}:${server.port}`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(`landing-page: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
