import { afterAll, describe, expect, test } from "bun:test";
import { createHttp, outboundHosts } from "./http.ts";

const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("other") });
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request, self) {
    const { pathname } = new URL(request.url);
    if (pathname === "/echo") return Response.json({ method: request.method, body: await request.text() }, { status: 201 });
    if (pathname === "/slow") await Bun.sleep(2_000);
    if (pathname === "/drip") {
      return new Response(
        new ReadableStream({
          async pull(controller) {
            controller.enqueue(new Uint8Array(10));
            await Bun.sleep(50);
          },
        }),
      );
    }
    if (pathname === "/bomb") return new Response(Bun.gzipSync(new Uint8Array(100_000)), { headers: { "content-encoding": "gzip" } });
    if (pathname === "/here") return Response.redirect("/echo", 302);
    if (pathname === "/loop") return Response.redirect("/loop", 302);
    if (pathname === "/away") return Response.redirect(`http://127.0.0.1:${other.port}/`, 302);
    return new Response(String(self.port));
  },
});
afterAll(() => Promise.all([server.stop(true), other.stop(true)]));

const base = `http://127.0.0.1:${server.port}`;
const http = createHttp([`127.0.0.1:${server.port}`, `127.0.0.1:${other.port}`]);

describe("the allowed hosts", () => {
  const strict = createHttp(["api.example.com", "*.example.org", "files.example.net:8443"]);

  test("come from app.toml", () => {
    expect(outboundHosts('schema = 1\n[network]\noutbound = ["api.example.com"]\n')).toEqual(["api.example.com"]);
    expect(outboundHosts("schema = 1\n")).toEqual([]);
  });

  test.each([
    "https://evil.example/",
    "https://api.example.com.evil.example/",
    "https://api.example.com:8443/",
    "https://files.example.net/",
    "https://example.org/",
    "https://a.b.example.org/",
    "https://evilexample.org/",
    "http://api.example.com/",
    "https://user:pass@api.example.com/",
    "file:///etc/passwd",
  ])("%s is refused at once", async (url) => {
    await expect(strict(url)).rejects.toMatchObject({ name: "OutboundError", reason: "not_allowed" });
  });

  test("a refusal says what to add", async () => {
    await expect(strict("https://mail.example.com/")).rejects.toThrow('[network] outbound = ["mail.example.com"]');
  });
});

test("a request and its answer pass unchanged", async () => {
  const response = await http(`${base}/echo`, { method: "POST", body: "hello" });
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ method: "POST", body: "hello" });
});

test("an option that would lead past the host list is left out", async () => {
  const past = { proxy: `http://127.0.0.1:${other.port}`, unix: "/tmp/none.sock" } as object;
  expect((await http(`${base}/echo`, past)).status).toBe(201);
});

test("redirects are followed on the same origin only", async () => {
  expect((await http(`${base}/here`)).status).toBe(201);
  for (const [path, init] of [["/away", {}], ["/loop", {}], ["/here", { method: "POST", body: "secret" }]] as const) {
    await expect(http(`${base}${path}`, init)).rejects.toMatchObject({ reason: "redirect" });
  }
});

test("time and size have a limit, the body included", async () => {
  await expect(http(`${base}/slow`, { timeoutMs: 100 })).rejects.toMatchObject({ reason: "timeout" });
  await expect(http(`${base}/drip`, { timeoutMs: 200 })).rejects.toMatchObject({ reason: "timeout" });
  await expect(http(`${base}/drip`, { maxBytes: 25 })).rejects.toMatchObject({ reason: "too_large" });
  await expect(http(`${base}/bomb`, { maxBytes: 50_000 })).rejects.toMatchObject({ reason: "too_large" });
  const whole = await http(`${base}/bomb`);
  expect(whole.headers.get("content-encoding")).toBeNull();
  expect((await whole.bytes()).length).toBe(100_000);
});

test("a host that is not there is an error, and the caller's own abort stays its own", async () => {
  await expect(createHttp(["127.0.0.1:1"])("http://127.0.0.1:1/")).rejects.toMatchObject({ reason: "unreachable" });
  const signal = AbortSignal.abort(new Error("mine"));
  await expect(http(`${base}/slow`, { signal })).rejects.toThrow("mine");
});
