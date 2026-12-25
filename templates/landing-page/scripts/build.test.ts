import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { buildSite, originOf } from "./build.ts";

const APP = join(import.meta.dir, "..");
let root = "";
beforeAll(async () => void (root = await mkdtemp(join(tmpdir(), "landing-page-"))));
afterAll(() => rm(root, { recursive: true, force: true }));

describe("this site", () => {
  let files: string[] = [];
  let origin = "";
  const read = (path: string) => Bun.file(join(root, "dist", path)).text();
  beforeAll(async () => {
    origin = originOf(await Bun.file(join(APP, "app.toml")).text());
    ({ files } = await buildSite(APP, join(root, "dist")));
  });
  const pages = () => files.filter((path) => path.endsWith(".html") && path !== "404.html");
  const address = (page: string) => `${origin}/${page.replace(/(^|\/)index\.html$/, "$1")}`;

  test("every page has what a search engine and a preview read, without a script", async () => {
    expect(pages().length).toBeGreaterThan(0);
    for (const page of pages()) {
      const html = await read(page);
      expect([page, html.split(`<link rel="canonical" href="${address(page)}">`).length]).toEqual([page, 2]);
      expect(html).toContain(`<meta property="og:url" content="${address(page)}">`);
      for (const property of ["og:title", "og:description"]) expect(html).toMatch(new RegExp(`<meta property="${property}" content="[^"]+">`));
      expect(html).toMatch(/<h1>[^<]+<\/h1>/);
    }
  });

  test("a page and its translation name each other", async () => {
    const alternates = async (page: string) => [...(await read(page)).matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(([, lang, url]) => `${lang} ${url}`);
    for (const page of pages()) {
      const named = await alternates(page);
      if (named.length > 0) expect(named.some((each) => each.endsWith(` ${address(page)}`))).toBe(true);
      for (const each of named) {
        const other = pages().find((one) => each.endsWith(` ${address(one)}`)) ?? "(missing)";
        expect([other, await alternates(other)]).toEqual([other, named]);
      }
    }
  });

  test("robots.txt names the sitemap, and that names every page", async () => {
    expect(await read("robots.txt")).toContain(`Sitemap: ${origin}/sitemap.xml`);
    const listed = [...(await read("sitemap.xml")).matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url!);
    expect(listed.toSorted()).toEqual(pages().map(address).toSorted());
  });

  test("the compressed copies hold the same", async () => {
    for (const page of pages()) {
      const plain = await read(page);
      expect(brotliDecompressSync(await Bun.file(join(root, "dist", `${page}.br`)).bytes()).toString()).toBe(plain);
      expect(gunzipSync(await Bun.file(join(root, "dist", `${page}.gz`)).bytes()).toString()).toBe(plain);
    }
  });
});

describe("a site with one page", () => {
  const PAGE = '<!doctype html><html lang="en"><head><title>A "b" &amp; c</title><meta name="description" content="d"></head><body><h1>x</h1></body></html>';
  let count = 0;
  /** Builds one page and the files beside it; answers with the page. */
  async function build(page: string, more: Record<string, string> = {}, host = "www.example.com"): Promise<string> {
    const dir = join(root, String(count++));
    const files = { "app.toml": `[network]\npublic = ["${host}", "other.example.com"]`, "static/ok.png": "png", "site/index.html": page, ...more };
    for (const [path, content] of Object.entries(files)) await Bun.write(join(dir, path), content);
    await buildSite(dir);
    return Bun.file(join(dir, "dist/index.html")).text();
  }
  const inBody = (html: string) => PAGE.replace("<h1>", `${html}<h1>`);

  test("gets the address of the first host, and its title and picture for a preview", async () => {
    const html = await build(PAGE.replace("</head>", '<meta property="og:image" content="/ok.png"></head>'));
    expect(html).toContain('<link rel="canonical" href="https://www.example.com/">');
    expect(html).toContain('<meta property="og:title" content="A &quot;b&quot; &amp; c">');
    expect(html).toContain('<meta property="og:image" content="https://www.example.com/ok.png">');
    expect(html).toContain('content="summary_large_image"');
    expect(html).not.toContain("<script");
  });

  test("keeps its script, and a robots.txt of its own", async () => {
    const html = await build(inBody('<script type="module" src="./main.ts"></script>'), { "site/main.ts": "document.title = 'y';", "static/robots.txt": "User-agent: *" });
    expect(html).toMatch(/<script[^>]* src="\/assets\/index-[a-z0-9]{8}\.js"/);
    expect(await Bun.file(join(root, String(count - 1), "dist/robots.txt")).text()).toBe("User-agent: *");
  });

  test.each([
    ["no title", PAGE.replace(/<title>.*<\/title>/, ""), "has no <title>"],
    ["no description", PAGE.replace('content="d"', ""), 'no <meta name="description">'],
    ["no language", PAGE.replace(' lang="en"', ""), "has no lang"],
    ["an image without alt", inBody('<img src="/ok.png">'), "/ok.png has no alt text"],
    ["a link that leads nowhere", inBody('<a href="/imprint/">Imprint</a>'), "/imprint/ leads to no file"],
    ["a picture for previews that is not there", PAGE.replace("</head>", '<meta property="og:image" content="/no.png"></head>'), "/no.png leads to no file"],
    ["an image of another host", inBody('<img alt="" src="https://cdn.example.net/a.png">'), "comes from another host"],
    ["a style in the HTML", inBody('<p style="color:red">x</p>'), "a style in the HTML"],
  ])("is refused with %s", async (_, page, reason) => {
    await expect(build(page)).rejects.toThrow(reason);
  });

  test("with a placeholder is built for example.com alone", async () => {
    const page = inBody("<p>[[full name]]</p>");
    expect(await build(page)).toContain("[[full name]]");
    await expect(build(page, {}, "www.example.org")).rejects.toThrow("site/index.html: [[full name]] is not filled in");
  });

  test("puts nothing of static/ where browsers keep files for a year", async () => {
    await expect(build(PAGE, { "static/assets/a.css": "a{}" })).rejects.toThrow("static/assets/a.css: assets/ is for the build's own files");
  });
});

test("a copy of the folder builds alone", async () => {
  const copy = join(root, "copy");
  for (const part of ["app.toml", "package.json", "scripts", "site", "static"]) await cp(join(APP, part), join(copy, part), { recursive: true });
  const child = Bun.spawn([process.execPath, "run", "build"], { cwd: copy, stdout: "ignore", stderr: "inherit" });
  expect(await child.exited).toBe(0);
});
