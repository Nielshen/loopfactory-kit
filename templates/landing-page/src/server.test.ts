import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brand } from "./brand.ts";
import { createApp, loadPages, parsePort } from "./server.ts";

const APP = join(import.meta.dir, "..");
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  const build = Bun.spawn([process.execPath, "run", "build"], { cwd: APP, stdout: "ignore", stderr: "inherit" });
  expect(await build.exited).toBe(0);
  app = createApp(await loadPages(join(APP, "dist")));
});
const get = (path: string, init?: RequestInit) => app(new Request(`http://localhost${path}`, init));

test("parsePort", () => {
  expect([undefined, " ", "3000"].map(parsePort)).toEqual([8080, 8080, 3000]);
  for (const raw of ["0", "65536", "abc", "80.5"]) expect(() => parsePort(raw)).toThrow("invalid PORT");
});

describe("the app", () => {
  test("answers the probe", async () => {
    const answer = get("/healthz");
    expect([answer.status, await answer.text()]).toEqual([200, "ok"]);
  });

  test("sends the page compressed, and asks to check it each time", async () => {
    const answer = get("/", { headers: { "accept-encoding": "gzip, br" } });
    expect(answer.status).toBe(200);
    const { headers } = answer;
    expect([headers.get("content-type"), headers.get("content-encoding"), headers.get("vary"), headers.get("cache-control")]).toEqual(["text/html; charset=utf-8", "br", "accept-encoding", "public, no-cache"]);
    expect(headers.get("content-security-policy")).toContain("default-src 'none'");
    const again = get("/", { headers: { "accept-encoding": "gzip, br", "if-none-match": headers.get("etag") ?? "" } });
    expect(again.status).toBe(304);
  });

  test("lets browsers keep the styles for a year", async () => {
    const [, style] = /href="(\/assets\/[^"]+\.css)"/.exec(await get("/").text()) ?? [];
    expect(get(style ?? "(missing)").headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  test("sends what is in .well-known, and no other dot name", async () => {
    const dir = await mkdtemp(join(tmpdir(), "landing-page-"));
    try {
      for (const path of ["index.html", ".well-known/security.txt", ".well-known/security.txt.br", ".env"]) await Bun.write(join(dir, path), "x");
      const web = await loadPages(dir);
      expect([web.files.toSorted(), web.leftOut]).toEqual([["/.well-known/security.txt", "/index.html"], ["/.env"]]);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  test("answers what is missing with the page for it", async () => {
    const answer = get("/no-such-page");
    expect([answer.status, answer.headers.get("content-type")]).toEqual([404, "text/html; charset=utf-8"]);
    expect(get("/api/items").status).toBe(404);
    expect(get("/", { method: "POST" }).status).toBe(405);
  });
});

test("the server starts, answers and ends with 0 on SIGTERM", async () => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = String(probe.port);
  await probe.stop(true);
  const child = Bun.spawn([process.execPath, "src/server.ts"], { cwd: APP, env: { ...process.env, PORT: port }, stdout: "pipe", stderr: "inherit" });
  try {
    const { value } = await child.stdout.getReader().read();
    expect(new TextDecoder().decode(value)).toContain(`:${port}`);
    // The connection stays open afterwards, as a proxy keeps it.
    const page = await fetch(`http://127.0.0.1:${port}/`);
    expect(await page.text()).toMatch(/<h1[ >]/);
    // What `open` says today reaches the server that runs.
    for (const answer of [page, await fetch(`http://127.0.0.1:${port}/healthz`)]) expect(answer.headers.get("x-robots-tag")).toBe(brand.open ? null : "noindex, nofollow");
    expect((await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: "x".repeat(2048) })).status).toBe(413);
    child.kill("SIGTERM");
    expect(await child.exited).toBe(0);
  } finally {
    child.kill("SIGKILL");
  }
});
