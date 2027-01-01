import { jobs } from "./jobs.ts";
import { connect, type Database } from "./kit/db.ts";
import { createHandler } from "./kit/endpoint.ts";
import { createHttp, type Http, outboundHosts } from "./kit/http.ts";
import { type JobRunner, startJobs } from "./kit/jobs.ts";
import { migrate } from "./kit/migrate.ts";
import { loadWeb, type Web } from "./kit/web.ts";
import { routes } from "./routes.ts";

export const DEFAULT_PORT = 8080;
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

export interface ServerOptions {
  port?: number;
  hostname?: string;
}

export interface Stoppable {
  stop(closeActiveConnections?: boolean): Promise<void> | void;
}

export interface ShutdownOptions {
  /** Milliseconds to wait for graceful drain before force-stopping; default 10_000. */
  timeoutMs?: number;
  /** Called once shutdown completes (0 on clean drain, 1 on error, force-stop, or timeout). */
  onExit?: (code: number) => void;
}

/** Parses `PORT` from the environment, falling back to `8080`. */
export function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_PORT;
  if (!/^[1-9][0-9]{0,4}$/.test(raw)) {
    throw new Error(`invalid PORT ${JSON.stringify(raw)}: expected an integer from 1 to 65535`);
  }
  const port = Number(raw);
  if (port < 1 || port > 65535) {
    throw new Error(`invalid PORT ${JSON.stringify(raw)}: expected an integer from 1 to 65535`);
  }
  return port;
}

/** Starts the HTTP server. */
export function createServer(handler: (request: Request) => Promise<Response>, options: ServerOptions = {}): Bun.Server<undefined> {
  const port = options.port ?? parsePort(process.env["PORT"]);
  const hostname = options.hostname ?? "0.0.0.0";
  return Bun.serve({
    port,
    hostname,
    fetch: handler,
    // How long a connection may be silent, also before its answer begins: the
    // most Bun allows. A query and an outgoing request end earlier, with a
    // reason, unless their own limit is set higher.
    idleTimeout: 255,
    // Never Bun's page with the source of an error, also without NODE_ENV=production.
    development: false,
    // Each endpoint has its own, smaller limit.
    maxRequestBodySize: 16 * 1024 * 1024,
  });
}

/** The app: its web files, if it has any, and every endpoint with what each handler gets. */
export function createApp({ sql, transaction }: Database, http: Http, web?: Web): (request: Request) => Promise<Response> {
  // Find out here who asks: read the session of the request, add the user to
  // Context, and throw HttpError(401, "unauthenticated") without one.
  const endpoints = createHandler(routes, () => ({ sql, transaction, http }));
  return async (request) => web?.handle(request) ?? endpoints(request);
}

/** Drains in-flight requests cleanly on SIGINT / SIGTERM; a second signal or timeout force-stops. */
export function registerShutdown(server: Stoppable, options: ShutdownOptions = {}): () => void {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const onExit = options.onExit ?? ((code: number) => process.exit(code));
  let shuttingDown = false;
  let exited = false;
  let forced = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const finish = (code: number) => {
    if (exited) return;
    exited = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    // stop(true) also resolves a pending stop(false), which would report 0.
    onExit(forced ? 1 : code);
  };

  const forceStop = () => {
    forced = true;
    Promise.resolve()
      .then(() => server.stop(true))
      .then(
        () => finish(1),
        () => finish(1),
      );
  };

  const shutdown = () => {
    if (shuttingDown) {
      forceStop();
      return;
    }
    shuttingDown = true;
    timer = setTimeout(forceStop, timeoutMs);
    Promise.resolve()
      .then(() => server.stop(false))
      .then(
        () => finish(0),
        () => finish(1),
      );
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
  };
}

async function main(): Promise<void> {
  const port = parsePort(process.env["PORT"]);
  const db = connect(process.env);
  let server: Bun.Server<undefined> | undefined;
  let runner: JobRunner | undefined;
  // Before the first wait: a stop during the start ends the process at once.
  registerShutdown({
    async stop(force) {
      // Together, for both have the same 10 s. The end of a job is still noted in the database.
      const ended = runner?.stop();
      await server?.stop(force);
      if (!force) await ended;
      await db.close();
    },
  });
  // `bun run build` makes them, in the image too, and names what goes to assets/ after its content.
  const web = await loadWeb({ dir: new URL("../dist", import.meta.url), immutable: ["/assets/"] });
  if (web.leftOut.length > 0) console.log(`web files: not served: ${web.leftOut.join(", ")}`);
  // After a wake from zero the database may take a moment, too.
  await db.ready(20_000);
  const ran = await migrate(db);
  if (ran.length > 0) console.log(`migrations: ran ${ran.join(", ")}`);
  const http = createHttp(outboundHosts(await Bun.file(new URL("../app.toml", import.meta.url)).text()));
  server = createServer(createApp(db, http, web), { port });
  runner = await startJobs(jobs, { sql: db.sql, transaction: db.transaction, http });
  console.log(`bun-app listening on http://${server.hostname}:${server.port}`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(`bun-app: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
