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

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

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

/** Handles an incoming HTTP request without external framework dependencies. */
export function handleRequest(request: Request): Response {
  const { pathname } = new URL(request.url);
  const method = request.method.toUpperCase();

  if (method !== "GET" && method !== "HEAD") {
    return Response.json(
      { error: "method_not_allowed" },
      { status: 405, headers: { ...SECURITY_HEADERS, allow: "GET, HEAD" } },
    );
  }

  if (pathname === "/healthz") {
    return new Response(method === "HEAD" ? null : "ok", {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  if (pathname === "/") {
    if (method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" },
      });
    }
    return Response.json(
      { status: "ok", service: "bun-app" },
      { status: 200, headers: SECURITY_HEADERS },
    );
  }

  if (method === "HEAD") {
    return new Response(null, {
      status: 404,
      headers: { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" },
    });
  }

  return Response.json(
    { error: "not_found" },
    { status: 404, headers: SECURITY_HEADERS },
  );
}

/** Starts the native Bun HTTP server. */
export function createServer(options: ServerOptions = {}): Bun.Server<undefined> {
  const port = options.port ?? parsePort(process.env["PORT"]);
  const hostname = options.hostname ?? "0.0.0.0";
  return Bun.serve({
    port,
    hostname,
    fetch: handleRequest,
  });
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

if (import.meta.main) {
  const server = createServer();
  registerShutdown(server);
  console.log(`bun-app listening on http://${server.hostname}:${server.port}`);
}
