import { describe, expect, test } from "bun:test";
import { DEFAULT_PORT, handleRequest, parsePort, registerShutdown } from "./server.ts";

describe("parsePort", () => {
  test("defaults to 8080 when unset or blank", () => {
    expect(parsePort(undefined)).toBe(DEFAULT_PORT);
    expect(parsePort("")).toBe(DEFAULT_PORT);
    expect(parsePort("   ")).toBe(DEFAULT_PORT);
  });

  test("parses valid ports", () => {
    expect(parsePort("8080")).toBe(8080);
    expect(parsePort("3000")).toBe(3000);
    expect(parsePort("65535")).toBe(65535);
  });

  test("refuses invalid ports", () => {
    expect(() => parsePort("0")).toThrow("invalid PORT");
    expect(() => parsePort("65536")).toThrow("invalid PORT");
    expect(() => parsePort("abc")).toThrow("invalid PORT");
    expect(() => parsePort("8080.5")).toThrow("invalid PORT");
  });
});

describe("handleRequest", () => {
  test("GET /healthz returns 200 ok", async () => {
    const res = handleRequest(new Request("http://localhost:8080/healthz"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe("ok");
  });

  test("HEAD /healthz returns 200 with empty body", async () => {
    const res = handleRequest(new Request("http://localhost:8080/healthz", { method: "HEAD" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  test("GET / returns JSON status", async () => {
    const res = handleRequest(new Request("http://localhost:8080/"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", service: "bun-app" });
  });

  test("unknown path returns 404", async () => {
    const res = handleRequest(new Request("http://localhost:8080/missing"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  test("HEAD on unknown path returns 404 with null body", async () => {
    const res = handleRequest(new Request("http://localhost:8080/missing", { method: "HEAD" }));
    expect(res.status).toBe(404);
    expect(res.body).toBeNull();
    expect(await res.text()).toBe("");
  });

  test("unsupported method returns 405 with Allow header", async () => {
    const res = handleRequest(new Request("http://localhost:8080/", { method: "POST" }));
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
    expect(await res.json()).toEqual({ error: "method_not_allowed" });
  });
});

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("registerShutdown", () => {
  test("drains gracefully and exits 0 on SIGTERM", async () => {
    const calls: (boolean | undefined)[] = [];
    const exits: number[] = [];
    const cleanup = registerShutdown(
      {
        stop(force) {
          calls.push(force);
        },
      },
      { onExit: (code) => exits.push(code) },
    );
    try {
      process.emit("SIGTERM");
      await flushMicrotasks();
      expect(calls).toEqual([false]);
      expect(exits).toEqual([0]);
    } finally {
      cleanup();
    }
  });

  test("exits 1 when server.stop rejects", async () => {
    const exits: number[] = [];
    const cleanup = registerShutdown(
      {
        stop() {
          return Promise.reject(new Error("drain failed"));
        },
      },
      { onExit: (code) => exits.push(code) },
    );
    try {
      process.emit("SIGTERM");
      await flushMicrotasks();
      expect(exits).toEqual([1]);
    } finally {
      cleanup();
    }
  });

  test("exits 1 when server.stop throws synchronously", async () => {
    const exits: number[] = [];
    const cleanup = registerShutdown(
      {
        stop() {
          throw new Error("sync stop failure");
        },
      },
      { onExit: (code) => exits.push(code) },
    );
    try {
      process.emit("SIGINT");
      await flushMicrotasks();
      expect(exits).toEqual([1]);
    } finally {
      cleanup();
    }
  });

  test("second signal during drain force-stops with stop(true) and exits 1", async () => {
    const calls: (boolean | undefined)[] = [];
    const exits: number[] = [];
    const cleanup = registerShutdown(
      {
        stop(force) {
          calls.push(force);
          if (!force) return new Promise<void>(() => {});
          return Promise.resolve();
        },
      },
      { timeoutMs: 60_000, onExit: (code) => exits.push(code) },
    );
    try {
      process.emit("SIGTERM");
      process.emit("SIGTERM");
      await flushMicrotasks();
      expect(calls).toEqual([false, true]);
      expect(exits).toEqual([1]);
    } finally {
      cleanup();
    }
  });

  test("exits 1 when stop(true) resolves the pending stop(false) first, as Bun does", async () => {
    let drained = () => {};
    const exits: number[] = [];
    const cleanup = registerShutdown(
      {
        stop(force) {
          if (force) return drained();
          return new Promise<void>((resolve) => {
            drained = resolve;
          });
        },
      },
      { timeoutMs: 15, onExit: (code) => exits.push(code) },
    );
    try {
      process.emit("SIGTERM");
      await Bun.sleep(40);
      expect(exits).toEqual([1]);
    } finally {
      cleanup();
    }
  });

  test("drain timeout force-stops with stop(true) and exits 1", async () => {
    const calls: (boolean | undefined)[] = [];
    const exits: number[] = [];
    const cleanup = registerShutdown(
      {
        stop(force) {
          calls.push(force);
          if (!force) return new Promise<void>(() => {});
          return Promise.resolve();
        },
      },
      { timeoutMs: 15, onExit: (code) => exits.push(code) },
    );
    try {
      process.emit("SIGTERM");
      await Bun.sleep(40);
      expect(calls).toEqual([false, true]);
      expect(exits).toEqual([1]);
    } finally {
      cleanup();
    }
  });
});

/** Runs `bun <args>`; `next()` returns the next piece of its output. */
function start(args: string[], env: Record<string, string> = {}) {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "inherit",
  });
  const reader = child.stdout.getReader();
  return { child, next: async () => new TextDecoder().decode((await reader.read()).value).trim() };
}

describe("a real SIGTERM", () => {
  test("finishes the open request, refuses new ones and exits 0", async () => {
    // The handler answers only after the signal: the request is open when it arrives.
    const { child, next } = start([
      "-e",
      `import { registerShutdown } from "./src/server.ts";
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        async fetch() {
          const signal = new Promise((resolve) => process.once("SIGTERM", resolve));
          console.log("open");
          await signal;
          await Bun.sleep(500);
          return new Response("done");
        },
      });
      registerShutdown(server);
      console.log(server.port);`,
    ]);
    try {
      const url = `http://127.0.0.1:${await next()}/`;
      const open = fetch(url).then((response) => response.text());
      expect(await next()).toBe("open");
      child.kill("SIGTERM");
      await Bun.sleep(200);
      await expect(fetch(url)).rejects.toThrow();
      expect(await open).toBe("done");
      expect(await child.exited).toBe(0);
    } finally {
      child.kill("SIGKILL");
    }
  });

  test("ends the app itself with exit code 0", async () => {
    const probe = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = String(probe.port);
    await probe.stop(true);
    const { child, next } = start(["src/server.ts"], { PORT: port });
    try {
      expect(await next()).toContain(`:${port}`);
      expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200);
      child.kill("SIGTERM");
      expect(await child.exited).toBe(0);
    } finally {
      child.kill("SIGKILL");
    }
  });
});
