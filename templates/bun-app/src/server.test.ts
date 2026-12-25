import { beforeAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type Database } from "./kit/db.ts";
import { migrate } from "./kit/migrate.ts";
import { START_MS, startPostgres } from "./kit/testing.ts";
import { createApp, DEFAULT_PORT, parsePort, registerShutdown } from "./server.ts";

// The server reads the pages at its start. The limit is long, for a busy machine.
beforeAll(async () => {
  const build = Bun.spawn([process.execPath, "run", "build"], { cwd: `${import.meta.dir}/..`, stdout: "ignore", stderr: "ignore" });
  expect(await build.exited).toBe(0);
}, 30_000);

/** These answers need no database. */
const handleRequest = createApp({} as Database, () => Promise.reject(new Error("no network")));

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
    const res = await handleRequest(new Request("http://localhost:8080/healthz"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe("ok");
  });

  test("HEAD /healthz returns 200 with empty body", async () => {
    const res = await handleRequest(new Request("http://localhost:8080/healthz", { method: "HEAD" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  test("GET / returns JSON status", async () => {
    const res = await handleRequest(new Request("http://localhost:8080/"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", service: "bun-app" });
  });

  test("unknown path returns 404", async () => {
    const res = await handleRequest(new Request("http://localhost:8080/missing"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  test("HEAD on unknown path returns 404 with null body", async () => {
    const res = await handleRequest(new Request("http://localhost:8080/missing", { method: "HEAD" }));
    expect(res.status).toBe(404);
    expect(res.body).toBeNull();
    expect(await res.text()).toBe("");
  });

  test("unsupported method returns 405 with Allow header", async () => {
    const res = await handleRequest(new Request("http://localhost:8080/", { method: "POST" }));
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

const APP = join(import.meta.dir, "..");

async function freePort(): Promise<string> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const { port } = probe;
  await probe.stop(true);
  return String(port);
}

/** Runs `bun <args>`; `next()` returns the next piece of its output. */
function start(args: string[], env: Record<string, string> = {}, cwd = APP) {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd,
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
    const port = await freePort();
    const postgres = await startPostgres();
    const { child, next } = start(["src/server.ts"], { PORT: port, DATABASE_URL: postgres.url });
    try {
      expect(await next()).toContain("migrations: ran 0001_");
      expect(await next()).toContain(`:${port}`);
      expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${port}/api/items`)).status).toBe(200);
      const page = await fetch(`http://127.0.0.1:${port}/`);
      expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
      const [, script] = /src="(\/assets\/index-[^"]+\.js)"/.exec(await page.text()) ?? [];
      const loaded = await fetch(`http://127.0.0.1:${port}${script}`);
      expect([loaded.status, loaded.headers.get("cache-control")]).toEqual([200, "public, max-age=31536000, immutable"]);
      child.kill("SIGTERM");
      expect(await child.exited).toBe(0);
    } finally {
      child.kill("SIGKILL");
      await postgres.close();
    }
  }, START_MS);

  test("tells a job that is on to stop, notes that and exits 0", async () => {
    // A copy of the app with a job, since its own list is empty.
    const copy = await mkdtemp(join(tmpdir(), "bun-app-job-"));
    const postgres = await startPostgres();
    const db = connect({ DATABASE_URL: postgres.url });
    let child: Bun.Subprocess | undefined;
    try {
      for (const part of ["src", "migrations", "dist", "app.toml"]) await cp(join(APP, part), join(copy, part), { recursive: true });
      await symlink(await realpath(join(APP, "node_modules")), join(copy, "node_modules"));
      await Bun.write(
        join(copy, "src/jobs.ts"),
        `export const jobs = { pull: { everyMinutes: 60, limitSeconds: 60, async run({ sql, transaction, http, signal }) {
          await sql\`select 1\`;
          console.log("begun with", typeof transaction, typeof http);
          await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
        } } };`,
      );
      await migrate(db);
      await db.sql`insert into kit_jobs (name, started_at) values ('pull', now() - interval '1 day')`;
      const started = start(["src/server.ts"], { PORT: await freePort(), DATABASE_URL: postgres.url }, copy);
      child = started.child;
      let said = "";
      for (let more = "-"; more !== "" && !said.includes("begun"); said += more) more = await started.next();
      expect(said).toContain("begun with function function");
      child.kill("SIGTERM");
      expect(await child.exited).toBe(0);
      expect(await db.sql`select again, lease_until from kit_jobs`).toEqual([{ again: true, lease_until: null }]);
    } finally {
      child?.kill("SIGKILL");
      await db.close();
      await postgres.close();
      await rm(copy, { recursive: true });
    }
  }, START_MS);

  test("ends the app at once while it still waits for its database", async () => {
    const postgres = await startPostgres();
    postgres.silent = true;
    const { child } = start(["src/server.ts"], { PORT: "8080", DATABASE_URL: postgres.url });
    try {
      while (postgres.accepted === 0) await Bun.sleep(10);
      const before = performance.now();
      child.kill("SIGTERM");
      expect(await child.exited).toBe(0);
      expect(performance.now() - before).toBeLessThan(3_000);
    } finally {
      child.kill("SIGKILL");
      await postgres.close();
    }
  }, START_MS);
});

test("without a database URL the app says what is missing and exits 1", async () => {
  const child = Bun.spawn([process.execPath, "src/server.ts"], {
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, DATABASE_URL: "" },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(await child.exited).toBe(1);
  const said = await new Response(child.stderr).text();
  expect(said).toContain("bun-app: DATABASE_URL is not set");
  expect(said.trim().split("\n")).toHaveLength(1);
});
