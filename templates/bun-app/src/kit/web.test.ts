import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasHash, loadWeb, type Web, type WebOptions } from "./web.ts";

const SECRET = "not for the web";
const SCRIPT = "console.log(1);\n".repeat(100);
const STYLE = "p { color: red }\n";

let root = "";
let made = 0;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bun-app-web-"));
  await Bun.write(join(root, "secret.txt"), SECRET);
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** A folder of its own for the files, inside a folder with a secret. */
async function folder(files: Readonly<Record<string, string | Uint8Array>>): Promise<string> {
  const dir = join(root, `web-${(made += 1)}`);
  await mkdir(dir);
  for (const [path, content] of Object.entries(files)) await Bun.write(join(dir, path), content);
  return dir;
}

const SITE = {
  "index.html": "<title>home</title>",
  "about.html": "<title>about</title>",
  "docs/index.html": "<title>docs</title>",
  "assets/main-96ry3rq5.js": SCRIPT,
  "assets/main-96ry3rq5.js.br": "as br",
  "assets/main-96ry3rq5.js.gz": Bun.gzipSync(SCRIPT),
  "styles.css": STYLE,
  "a name.txt": "blank",
  "100%.txt": "percent",
  "clip.mp4": "0123456789",
  "clip.vtt": "WEBVTT",
  "old.HTM": "old",
  "data.unknown": "?",
};

const load = async (options: Partial<WebOptions> = {}, files: Readonly<Record<string, string | Uint8Array>> = SITE) => loadWeb({ dir: await folder(files), ...options });

const ask = (web: Web, path: string, headers: Record<string, string> = {}, method = "GET") => web.handle(new Request(`http://app.example.com${path}`, { method, headers }));
/** The answer, which has to be there. */
function got(...asked: Parameters<typeof ask>): Response {
  const response = ask(...asked);
  if (response === undefined) throw new Error(`no answer for ${asked[1]}`);
  return response;
}

describe("a file", () => {
  test("goes out with its type and the headers of a page", async () => {
    const web = await load();
    const types = { "/index.html": "text/html; charset=utf-8", "/styles.css": "text/css; charset=utf-8", "/assets/main-96ry3rq5.js": "text/javascript; charset=utf-8", "/clip.mp4": "video/mp4", "/old.HTM": "text/html; charset=utf-8", "/clip.vtt": "text/vtt; charset=utf-8", "/data.unknown": "application/octet-stream" };
    for (const [path, type] of Object.entries(types)) {
      const response = got(web, path);
      expect([path, response.status, response.headers.get("content-type")]).toEqual([path, 200, type]);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("referrer-policy")).toBe("same-origin");
      expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
      expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(response.headers.get("permissions-policy")).toBe("camera=(), geolocation=(), microphone=()");
      expect(response.headers.get("content-security-policy")).toBe(
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src 'self'; manifest-src 'self'; worker-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      );
    }
    expect(await got(web, "/styles.css").text()).toBe(STYLE);
    expect(await got(web, "/a%20name.txt?v=2").text()).toBe("blank");
    expect(await got(web, "/100%25.txt").text()).toBe("percent");
  });

  test("is kept for a year only with a hash in its name, and a page never", async () => {
    const files = { "main-96ry3rq5.js": "", "main.js": "", "index.html": "", "page-96ry3rq5.html": "", "assets/index-DiwrgTda.js": "" };
    const cache = (web: Web, path: string) => got(web, path).headers.get("cache-control");
    const forever = "public, max-age=31536000, immutable";
    const web = await load({}, files);
    expect(cache(web, "/main-96ry3rq5.js")).toBe(forever);
    for (const path of ["/", "/main.js", "/page-96ry3rq5.html", "/assets/index-DiwrgTda.js"]) expect([path, cache(web, path)]).toEqual([path, "public, no-cache"]);
    const vite = await load({ immutable: ["/assets/"] }, files);
    expect(cache(vite, "/assets/index-DiwrgTda.js")).toBe(forever);
    expect(cache(vite, "/main.js")).toBe("public, no-cache");
  });

  test("a name shows a hash by the rule for static sites", () => {
    for (const name of ["index-96ry3rq5.css", "main.96ry3rq5.js.map", "logo-0a1b2c3d4e5f6071.svg"]) expect([name, hasHash(`/${name}`)]).toEqual([name, true]);
    for (const name of ["logo.svg", "hero-1280x720.png", "font-400latin.woff2", "report-2026abcd.pdf", "terms-1dec2026.pdf"]) expect([name, hasHash(`/${name}`)]).toEqual([name, false]);
  });

  test("has another tag as soon as its content differs, also with the same length", async () => {
    const tag = async (content: string, name = "index.html") => got(await load({}, { [name]: content }), `/${name}`).headers.get("etag");
    expect(await tag("one")).not.toBe(await tag("two"));
    expect(await tag("one")).toBe(await tag("one", "other.html"));
  });

  test("is not sent again to a browser that has it", async () => {
    const web = await load();
    const etag = got(web, "/styles.css").headers.get("etag") ?? "";
    expect(etag).toMatch(/^"[\w-]{27}"$/);
    for (const known of [etag, `W/${etag}`, `"other", ${etag}`, "*"]) {
      const response = got(web, "/styles.css", { "if-none-match": known });
      expect([known, response.status, await response.text()]).toEqual([known, 304, ""]);
      expect([response.headers.get("etag"), response.headers.get("cache-control"), response.headers.get("content-type")]).toEqual([etag, "public, no-cache", null]);
    }
    for (const other of ['"other"', etag.slice(1, -1), ""]) expect(got(web, "/styles.css", { "if-none-match": other }).status).toBe(200);
    expect(got(web, "/index.html").headers.get("etag")).not.toBe(etag);
  });

  test("goes out compressed as the build made it, if the browser takes that", async () => {
    const web = await load();
    const path = "/assets/main-96ry3rq5.js";
    const coding = (accept: string) => got(web, path, { "accept-encoding": accept }).headers.get("content-encoding");
    const cases = { "gzip, deflate, br, zstd": "br", gzip: "gzip", "br;q=0, GZIP;q=0.5": "gzip", "*": "br", "br;q=0, *": "gzip", "*;q=0": null, identity: null, "": null, "br;q=x": null };
    for (const [accept, expected] of Object.entries(cases)) expect([accept, coding(accept)]).toEqual([accept, expected]);
    const br = got(web, path, { "accept-encoding": "br" });
    expect([br.headers.get("content-type"), br.headers.get("vary"), await br.text()]).toEqual(["text/javascript; charset=utf-8", "accept-encoding", "as br"]);
    const plain = got(web, path);
    expect([plain.headers.get("vary"), await plain.text()]).toEqual(["accept-encoding", SCRIPT]);
    expect(plain.headers.get("etag")).not.toBe(br.headers.get("etag"));
    expect(got(web, path, { "accept-encoding": "br", "if-none-match": plain.headers.get("etag") ?? "" }).status).toBe(200);
    expect(got(web, "/styles.css").headers.get("vary")).toBeNull();
    expect(web.files).not.toContain(`${path}.br`);
    expect(ask(web, `${path}.br`)).toBeUndefined();
  });

  test("goes out in parts, as a video in Safari needs", async () => {
    const web = await load();
    const part = async (range: string, more: Record<string, string> = {}) => {
      const response = got(web, "/clip.mp4", { range, ...more });
      return [response.status, response.headers.get("content-range"), await response.text()];
    };
    expect(await part("bytes=0-1")).toEqual([206, "bytes 0-1/10", "01"]);
    expect(await part("bytes=7-")).toEqual([206, "bytes 7-9/10", "789"]);
    expect(await part("bytes=-3")).toEqual([206, "bytes 7-9/10", "789"]);
    expect(await part("bytes=-99")).toEqual([206, "bytes 0-9/10", "0123456789"]);
    expect(await part("bytes=8-99")).toEqual([206, "bytes 8-9/10", "89"]);
    for (const outside of ["bytes=10-", "bytes=99-100", "bytes=-0"]) expect([outside, ...(await part(outside))]).toEqual([outside, 416, "bytes */10", ""]);
    for (const none of ["bytes=5-2", "bytes=-", "bytes=0-1,3-4", "lines=0-1", "bytes=a-b", `bytes=0-${"9".repeat(99)}`]) expect([none, ...(await part(none))]).toEqual([none, 200, null, "0123456789"]);
    expect(got(web, "/clip.mp4", { range: "bytes=10-" }).headers.get("cache-control")).toBe("no-store");
    const etag = got(web, "/clip.mp4").headers.get("etag") ?? "";
    expect((await part("bytes=0-1", { "if-range": etag }))[0]).toBe(206);
    expect((await part("bytes=0-1", { "if-range": '"older"' }))[0]).toBe(200);
    // Of the plain file, whatever the browser takes.
    const script = got(web, "/assets/main-96ry3rq5.js", { range: "bytes=0-6", "accept-encoding": "br" });
    expect([script.headers.get("content-encoding"), await script.text()]).toEqual([null, "console"]);
  });
});

describe("an address", () => {
  test("of a folder leads to its index, with the slash its relative links need", async () => {
    const web = await load();
    expect(await got(web, "/").text()).toBe("<title>home</title>");
    expect(await got(web, "/docs/").text()).toBe("<title>docs</title>");
    const moved = got(web, "/docs?a=1&b=//x");
    expect([moved.status, moved.headers.get("location")]).toEqual([308, "/docs/?a=1&b=//x"]);
    for (const header of ["content-security-policy", "x-content-type-options", "referrer-policy"]) expect([header, moved.headers.get(header)]).toEqual([header, got(web, "/docs/").headers.get(header)]);
  });

  test("without a file is left to the endpoints, whatever it looks like", async () => {
    const web = await load();
    for (const path of ["/about", "/missing", "/missing.js", "/assets/", "/Index.html", "/index.html/", "//index.html", "/api/items", "/auth/login", "/healthz"]) expect([path, ask(web, path)]).toEqual([path, undefined]);
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) expect([method, ask(web, "/index.html", {}, method)]).toEqual([method, undefined]);
  });

  test("without a file gets the app's own page, with 404", async () => {
    const web = await load({}, { ...SITE, "404.html": "<title>gone</title>" });
    for (const path of ["/missing", "/missing.js", "/assets/old-96ry3rq5.js"]) {
      const response = got(web, path, { "if-none-match": "*", range: "bytes=0-1" });
      expect([path, response.status, response.headers.get("cache-control"), await response.text()]).toEqual([path, 404, "no-store", "<title>gone</title>"]);
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    }
    expect(ask(web, "/api/missing")).toBeUndefined();
  });

  test("of a page in an app that routes in the browser gets index.html, a missing file does not", async () => {
    const web = await load({ spa: true });
    for (const path of ["/items", "/items/7/edit", "/items/", "/apis", "/docs/more"]) expect([path, await got(web, path).text()]).toEqual([path, "<title>home</title>"]);
    expect(await got(web, "/docs/").text()).toBe("<title>docs</title>");
    for (const path of ["/missing.js", "/assets/chunk", "/.git/config", "/.env", "/api", "/api/x", "/%61pi/x", "/auth/x", "/healthz"]) expect([path, ask(web, path)]).toEqual([path, undefined]);
  });

  test("HEAD has the headers without the body, over the wire too", async () => {
    const web = await load();
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => web.handle(request) ?? new Response("endpoints", { status: 404 }) });
    try {
      const send = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);
      const head = await send("/styles.css", { method: "HEAD" });
      expect([head.status, head.headers.get("content-length"), await head.text()]).toEqual([200, String(STYLE.length), ""]);
      const whole = await send("/styles.css");
      expect([whole.headers.get("content-length"), whole.headers.get("content-type"), await whole.text()]).toEqual([String(STYLE.length), "text/css; charset=utf-8", STYLE]);
      const part = await send("/clip.mp4", { headers: { range: "bytes=2-4" } });
      expect([part.status, part.headers.get("content-range"), part.headers.get("content-length"), await part.text()]).toEqual([206, "bytes 2-4/10", "3", "234"]);
      const known = await send("/styles.css", { headers: { "if-none-match": whole.headers.get("etag") ?? "" } });
      expect([known.status, await known.text()]).toEqual([304, ""]);
      // `fetch` unpacks it: what arrives is the script.
      const packed = await send("/assets/main-96ry3rq5.js", { headers: { "accept-encoding": "gzip" } });
      expect([packed.headers.get("content-encoding"), await packed.text()]).toEqual(["gzip", SCRIPT]);
    } finally {
      await server.stop(true);
    }
  });
});

/** Paths that try to leave the folder, to name a file in another way or to break the reading of the path. */
const HOSTILE = [
  "/../secret.txt",
  "/../../../../../../etc/passwd",
  "/%2e%2e/secret.txt",
  "/.%2e/secret.txt",
  "/%2E%2E%2Fsecret.txt",
  "/..%2fsecret.txt",
  "/..%5csecret.txt",
  "/..\\secret.txt",
  "/docs/..%2f..%2fsecret.txt",
  "/docs%2f..%2f..%2fsecret.txt",
  "/%252e%252e/secret.txt",
  "/%252e%252e%252fsecret.txt",
  "/..;/secret.txt",
  "/....//secret.txt",
  "/./../secret.txt",
  "//etc/passwd",
  "///etc/passwd",
  "/etc/passwd",
  "/file:///etc/passwd",
  "/secret.txt%00.html",
  "/index.html%00",
  "/%00",
  "/index.html%0d%0aset-cookie:%20a=b",
  "/%c0%ae%c0%ae/secret.txt",
  "/%e0%80%ae%e0%80%ae/secret.txt",
  "/%",
  "/%zz",
  "/%ff",
  "/\u2025/secret.txt",
  "/.env",
  "/%2eenv",
  "/.git/config",
  "/docs/.env",
  "/main.js.map",
  "/main.js%2emap",
  "/__proto__",
  "/constructor",
  "/index.html::$DATA",
  "/INDEX.HTML",
  "/index.html.",
  "/index.html%20",
  `/${"a/".repeat(4_000)}`,
  `/${"%2e%2e/".repeat(1_000)}secret.txt`,
];

describe("a hostile path", () => {
  const files = { ...SITE, ".env": SECRET, ".git/config": SECRET, "docs/.env": SECRET, "main.js": "", "main.js.map": SECRET, "main.js.map.gz": SECRET, "old.js.map.br": SECRET };

  test("finds no file, whether `Request` or the server reads it", async () => {
    const web = await load({}, files);
    expect(web.leftOut).toEqual(["/.env", "/.git/config", "/docs/.env", "/main.js.map", "/old.js.map.br"]);
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => web.handle(request) ?? new Response("endpoints", { status: 404 }) });
    try {
      for (const path of HOSTILE) {
        // `Request` takes the dots out before anybody sees them, so none may be left with a file.
        expect([path, ask(web, path)]).toEqual([path, undefined]);
        const answer = await raw(server.port ?? 0, path);
        expect([path, /^HTTP\/1\.1 40[04] /.test(answer), answer.includes(SECRET), answer.includes("root:")]).toEqual([path, true, false, false]);
      }
    } finally {
      await server.stop(true);
    }
  });

  test("shows an app that routes in the browser at most its own index", async () => {
    const web = await load({ spa: true }, files);
    for (const path of HOSTILE) expect([path, ["none", "/index.html"].includes(web.find(new Request(`http://a${path}`))?.path ?? "none")]).toEqual([path, true]);
  });

  test("a broken Host is no reason to fail", async () => {
    const web = await load({ spa: true });
    expect(web.handle({ method: "GET", url: "/index.html", headers: new Headers() } as Request)).toBeUndefined();
  });
});

/** The path as it stands, where `fetch` would tidy it up. */
function raw(port: number, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let answer = "";
    const socket = connect(port, "127.0.0.1", () => socket.write(`GET ${path} HTTP/1.1\r\nHost: app.example.com\r\nConnection: close\r\n\r\n`));
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => void (answer += chunk));
    socket.on("close", () => resolve(answer));
    socket.on("error", reject);
  });
}

describe("a private folder", () => {
  const files = { ...SITE, "members/index.html": SECRET, "members/list.html": SECRET, "members/assets/list-96ry3rq5.js": SECRET, "members/report-96ry3rq5.pdf": SECRET, "members/data.json": SECRET, "members.html": "<title>join</title>" };
  const inside = ["/members/", "/members", "/%6dembers/", "/x/../members/", "/members/index.html", "/members/%6cist%2ehtml", "/members/list.html", "/members/assets/list-96ry3rq5.js", "/members/report-96ry3rq5.pdf", "/members/data.json"];
  const find = (web: Web, path: string, headers: Record<string, string> = {}) => web.find(new Request(`http://app.example.com${path}`, { headers }));

  test("is never served by `handle`, however an address is written", async () => {
    for (const more of [{}, { spa: true }, { immutable: ["/members/assets/"] }]) {
      const web = await load({ privateFolders: ["/members/"], ...more }, files);
      for (const path of inside) {
        expect([path, ask(web, path)]).toEqual([path, undefined]);
        const found = find(web, path);
        expect([path, found?.isPrivate, found?.path.startsWith("/members/")]).toEqual([path, true, true]);
      }
      for (const path of ["/", "/members.html", "/assets/main-96ry3rq5.js"]) expect([path, find(web, path)?.isPrivate, ask(web, path)?.status]).toEqual([path, false, 200]);
    }
  });

  test("stays with no cache in between, and the browser asks for each file each time", async () => {
    const web = await load({ privateFolders: ["/members/"], immutable: ["/members/assets/"] }, files);
    for (const path of inside) expect([path, find(web, path)?.response().headers.get("cache-control")]).toEqual([path, path.endsWith(".js") ? "private, no-cache" : "private, no-store"]);
    const page = find(web, "/members/list.html")?.response();
    expect(await page?.text()).toBe(SECRET);
    expect(find(web, "/members/list.html", { "if-none-match": page?.headers.get("etag") ?? "" })?.response().headers.get("cache-control")).toBe("private, no-store");
  });

  test("can be all there is, the page for a missing file too", async () => {
    const web = await load({ privateFolders: ["/"] }, { ...SITE, "404.html": "gone" });
    for (const path of ["/", "/styles.css", "/missing"]) expect([path, find(web, path)?.isPrivate, ask(web, path)]).toEqual([path, true, undefined]);
    const routed = await load({ privateFolders: ["/"], spa: true });
    expect([find(routed, "/items/7")?.isPrivate, ask(routed, "/items/7")]).toEqual([true, undefined]);
  });

  test("the file, not the address, is what a missing page and a folder are known by", async () => {
    const web = await load({ spa: true }, { ...SITE, "404.html": "gone" });
    const paths = { "/missing.js": "/404.html", "/items/7": "/index.html", "/docs": "/docs/index.html", "/%64ocs/": "/docs/index.html" };
    for (const [address, path] of Object.entries(paths)) expect([address, find(web, address)?.path]).toEqual([address, path]);
  });
});

describe("the start", () => {
  const reason = async (options: Partial<WebOptions>, files?: Record<string, string>) => {
    try {
      await load(options, files);
      return "started";
    } catch (error) {
      return (error as Error).message;
    }
  };

  test("serves a dot file or a source map only if it is named", async () => {
    const files = { "index.html": "", ".well-known/security.txt": "Contact: mailto:a@example.com", ".well-known/other": "", "main.js.map": "{}" };
    const web = await load({ include: ["/.well-known/security.txt", "/main.js.map"] }, files);
    expect(web.leftOut).toEqual(["/.well-known/other"]);
    expect(await got(web, "/.well-known/security.txt").text()).toBe("Contact: mailto:a@example.com");
    expect(got(web, "/main.js.map").headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(ask(web, "/.well-known/other")).toBeUndefined();
    expect(await reason({ include: [".well-known/security.txt"] }, files)).toContain("include names .well-known/security.txt, which");
  });

  test("says which limit the folder passes", async () => {
    const files = { "a.txt": "12345", "b/c.txt": "12345", ".env": "" };
    expect(await reason({ maxFiles: 3, maxFileBytes: 5, maxBytes: 10 }, files)).toBe("started");
    expect(await reason({ maxFiles: 2 }, files)).toMatch(/^web files: more than 2 files in .+ \(maxFiles\)$/);
    expect(await reason({ maxFileBytes: 4 }, files)).toBe("web files: /a.txt has 5 bytes, at most 4 are allowed (maxFileBytes)");
    expect(await reason({ maxBytes: 9 }, files)).toMatch(/^web files: more than 9 bytes in all in .+ \(maxBytes\)$/);
    expect(await reason({ maxBytes: 9 }, { "a.js": "12345", "a.js.br": "12345" })).toContain("(maxBytes)");
  });

  test("refuses a folder that is not there, a link, and a file no request could reach", async () => {
    expect(await reason({ dir: join(root, "none") })).toMatch(/^web files: .+ cannot be read \(ENOENT\); build the pages first$/);
    const dir = await folder({ "index.html": "" });
    await symlink(join(root, "secret.txt"), join(dir, "link.txt"));
    expect(await reason({ dir })).toBe("web files: /link.txt is no plain file");
    for (const path of ["api/x.json", "auth/index.html", "healthz"]) expect(await reason({}, { [path]: "" })).toContain(`/${path} can never be served`);
    expect(await reason({ spa: true }, { "a.html": "" })).toContain("spa needs an index.html");
    for (const path of ["a\\b.txt", "a\nb.txt"]) expect(await reason({}, { [path]: "" })).toContain("a backslash or a control character");
    for (const folder of ["assets/", "/assets"]) for (const option of ["immutable", "privateFolders"]) expect(await reason({ [option]: [folder] })).toBe(`web files: ${folder} is no folder; write it as in /assets/`);
    expect(await reason({ privateFolders: ["/member/"] })).toContain("privateFolders names /member/, which has no file");
    expect(await reason({ include: ["/a.js.map.gz"] }, { "a.js.map": "", "a.js.map.gz": "" })).toContain("as a file of its own");
  });

  test("the policy and the headers can only be widened by name", async () => {
    const web = await load({
      csp: { "connect-src": ["https://api.example.com", "wss:"], "frame-src": ["https://maps.example.com"], "frame-ancestors": ["'self'"], "style-src-attr": ["'unsafe-inline'"] },
      headers: { "Cross-Origin-Opener-Policy": "unsafe-none", "x-robots-tag": "noindex" },
    });
    const { headers } = got(web, "/");
    const csp = (headers.get("content-security-policy") ?? "").split("; ");
    for (const directive of ["default-src 'none'", "connect-src 'self' https://api.example.com wss:", "frame-src https://maps.example.com", "frame-ancestors 'self'", "style-src-attr 'unsafe-inline'", "script-src 'self'"]) expect(csp).toContain(directive);
    expect([headers.get("cross-origin-opener-policy"), headers.get("x-robots-tag"), headers.get("x-content-type-options")]).toEqual(["unsafe-none", "noindex", "nosniff"]);
    for (const source of ["a; script-src *", "a b", "a,b", "", "'none'", "a\r\nb"]) expect(await reason({ csp: { "img-src": [source] } })).toContain("csp adds sources");
    for (const word of ["self", "None", "unsafe-inline", "sha256-abc=", "nonce-abc", "strict-dynamic"]) expect(await reason({ csp: { "script-src": [word] } })).toBe(`web files: csp: ${word} in script-src needs quotes of its own: "'${word}'"`);
    expect(await reason({ csp: { "script-src": ["self.example.com", "nonce-a.example.com", "'sha256-abc='"] } })).toBe("started");
    expect(await reason({ csp: { "img-src *; script-src": ["*"] } as object })).toContain("csp does not know");
    for (const [name, value] of [["x-a", "a\nb"], ["x a", "b"], ["x-a", "\u2025"]] as const) expect(await reason({ headers: { [name]: value } })).toContain("is not valid in a header");
    expect(await reason({ headers: { "Content-Security-Policy": "default-src *" } })).toContain("add to it with csp");
    expect(await reason({ headers: { "Cache-Control": "no-store" } })).toContain("headers cannot set cache-control");
  });
});
