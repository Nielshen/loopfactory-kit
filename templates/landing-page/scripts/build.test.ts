import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { buildSite } from "./build.ts";
import { copyApp, HOST, opened } from "./testing.ts";

const APP = join(import.meta.dir, "..");
let root = "";
beforeAll(async () => void (root = await mkdtemp(join(tmpdir(), "landing-page-"))));
afterAll(() => rm(root, { recursive: true, force: true }));

// Holds for any site made from this template: what a page may leave out or say itself is not asked for.
describe("this site", () => {
  // As it is once it is public: what search engines read is there only then.
  const origin = `https://${HOST}`;
  /** The pages for search engines, by address. */
  const pages = new Map<string, string>();
  const read = (path: string) => Bun.file(join(root, "dist", path)).text();
  beforeAll(async () => {
    const { files } = await buildSite(await copyApp(join(root, "open"), opened), join(root, "dist"), opened);
    for (const path of files.filter((each) => each.endsWith(".html"))) {
      const html = await read(path);
      if (html.includes('rel="canonical"')) pages.set(`${origin}/${path.replace(/(^|\/)index\.html$/, "$1")}`, html);
    }
  });

  test("every page has what a search engine and a preview read, without a script", () => {
    expect(pages.size).toBeGreaterThan(0);
    for (const [address, html] of pages) {
      for (const tag of [/<link rel="canonical" href="https:\/\/[^"]+">/g, /<meta property="og:url" content="https:\/\/[^"]+">/g, /<meta property="og:title" content="[^"]+">/g, /<meta property="og:description" content="[^"]+">/g]) {
        expect([address, html.match(tag)?.length]).toEqual([address, 1]);
      }
      expect(html).toMatch(/<h1[ >]/);
    }
  });

  test("a page and its translation name each other", () => {
    const alternates = (html = "") => [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(([, lang, url]) => ({ lang, url: url! }));
    for (const [address, html] of pages) {
      const named = alternates(html);
      if (named.length > 0) expect(named.map(({ url }) => url)).toContain(address);
      // One with `noindex` is not asked.
      for (const { url } of named) if (pages.has(url)) expect([url, alternates(pages.get(url)).map((each) => each.url)]).toEqual([url, expect.arrayContaining([address])]);
    }
  });

  test("the compressed copies hold the same", async () => {
    const plain = await read("index.html");
    expect(brotliDecompressSync(await Bun.file(join(root, "dist/index.html.br")).bytes()).toString()).toBe(plain);
    expect(gunzipSync(await Bun.file(join(root, "dist/index.html.gz")).bytes()).toString()).toBe(plain);
  });
});

describe("a site with one page", () => {
  const PAGE = '<!doctype html><html lang="en"><head><title>A "b" &amp; c</title><meta name="description" content="d"></head><body><h1>x</h1></body></html>';
  let count = 0;
  /** Builds one page and the files beside it; answers with the page. */
  async function build(page: string, more: Record<string, string> = {}, who = opened): Promise<string> {
    const dir = join(root, String(count++));
    const files = { "app.toml": who.open ? '[network]\npublic = ["www.shop.example", "other.shop.example"]' : "schema = 1", "static/ok.png": "png", "site/index.html": page, ...more };
    for (const [path, content] of Object.entries(files)) await Bun.write(join(dir, path), content);
    await buildSite(dir, undefined, who);
    return Bun.file(join(dir, "dist/index.html")).text();
  }
  const built = (path: string) => Bun.file(join(root, String(count - 1), "dist", path)).text();
  const inHead = (html: string) => PAGE.replace("</head>", `${html}</head>`);
  const inBody = (html: string) => PAGE.replace("<h1>", `${html}<h1>`);

  test("gets the address of the first host, and its title and picture for a preview", async () => {
    const html = await build(inHead('<meta property="og:image" content="/ok.png">'));
    expect(html).toContain('<link rel="canonical" href="https://www.shop.example/">');
    expect(html).toContain('<meta property="og:title" content="A &quot;b&quot; &amp; c">');
    expect(html).toContain('<meta property="og:image" content="https://www.shop.example/ok.png">');
    expect(html).toContain('content="summary_large_image"');
    expect(html).not.toContain("<script");
    expect(await Array.fromAsync(new Bun.Glob("**/*.js").scan(join(root, String(count - 1), "dist")))).toEqual([]);
    expect(await built("robots.txt")).toContain("Sitemap: https://www.shop.example/sitemap.xml");
  });

  test("keeps the data for previews it has itself", async () => {
    const html = await build(inHead('<meta property="og:title" content="own"><link rel="canonical" href="https://other.shop.example/">'));
    expect([html.match(/og:title/g), html.match(/rel="canonical"/g)].map((found) => found?.length)).toEqual([1, 1]);
    expect(html).toContain('content="own"');
  });

  test("lists its pages in a valid sitemap, which a page may link", async () => {
    const hidden = inHead('<meta name="robots" content="none">');
    await build(inBody('<a href="/sitemap.xml">All</a><a href="/a%26b.html">b</a>'), { "site/copy.html": inHead('<link rel="canonical" href="/">'), "site/a&b.html": PAGE, "site/x.html": hidden, "site/y.html": hidden.replace("none", "noindex") });
    const listed = [...(await built("sitemap.xml")).matchAll(/<loc>(.*)<\/loc>/g)].map(([, url]) => url);
    expect(listed).toEqual(["https://www.shop.example/a%26b.html", "https://www.shop.example/"]);
    expect(await built("x.html")).not.toContain("canonical");
  });

  test("keeps its script, and a robots.txt and a sitemap of its own", async () => {
    const html = await build(inBody('<script type="module" src="./main.ts"></script>'), { "site/main.ts": "document.title = 'y';", "static/robots.txt": "User-agent: *", "static/sitemap.xml": "<own/>" });
    expect(html).toMatch(/<script[^>]* src="\/assets\/index-[a-z0-9]{8}\.js"/);
    expect([await built("robots.txt"), await built("sitemap.xml")]).toEqual(["User-agent: *", "<own/>"]);
  });

  test.each([
    ["no title", PAGE.replace(/<title>.*<\/title>/, ""), "has no <title>"],
    ["no description", PAGE.replace('content="d"', ""), 'no <meta name="description">'],
    ["no language", PAGE.replace(' lang="en"', ""), "has no lang"],
    ["an image without alt", inBody('<img src="/ok.png">'), "/ok.png has no alt text"],
    ["a link that leads nowhere", inBody('<a href="/imprint/">Imprint</a>'), "/imprint/ leads to no file"],
    ["a picture for previews that is not there", inHead('<meta property="og:image" content="/no.png">'), "/no.png leads to no file"],
    ["an image of another host", inBody('<img alt="" src="https://cdn.example.net/a.png">'), "is on another host"],
    ["a set of images of another host", inBody('<img alt="" src="/ok.png" srcset="/ok.png 1x, https://cdn.example.net/a.png 2x">'), "a.png is on another host"],
    ["a poster of another host", inBody('<video poster="//cdn.example.net/a.png"></video>'), "is on another host"],
    ["a form that leads to another host", inBody('<form action="https://forms.example.net/x"></form>'), "is on another host"],
    ["a button that sends to another host", inBody('<button type="submit" formaction="https://forms.example.net/x">x</button>'), "is on another host"],
    ["a base address", inHead('<base href="/x/">'), "<base> changes"],
    ["a host to connect to early", inHead('<link rel="preconnect" href="https://fonts.example.net">'), "is on another host"],
    ["a script in the HTML", inBody('<script type="text/plain">x</script>'), "a script in the HTML"],
    ["a script in an attribute", inBody('<button type="button" onclick="x()">x</button>'), "is a script in the HTML"],
    ["a broken address", inBody('<a href="/%zz">x</a>'), "site/index.html: /%zz is no address"],
    ["a style in the HTML", inBody('<p style="color:red">x</p>'), "a style in the HTML"],
  ])("is refused with %s", async (_, page, reason) => {
    await expect(build(page)).rejects.toThrow(reason);
  });

  test("may name other hosts where nothing is loaded from them", async () => {
    const page = inBody('<a href="https://o.example.net/100%">x</a><img alt="" src="/ok.png" srcset="data:image/png;base64,AAAA 1x, /ok.png 2x">');
    const more = { "static/a.css": "/* url(https://o.example.net/a) */", "static/a.json": "[[1,2]]" };
    expect(await build(page.replace("</head>", '<link rel="privacy-policy" href="https://o.example.net/p"></head>'), more)).toContain("100%");
  });

  test("with a placeholder is built only while it is closed", async () => {
    const page = inBody("<p>[[full name]]</p>");
    expect(await build(page, {}, { ...opened, open: false })).toContain("[[full name]]");
    await expect(build(page)).rejects.toThrow("site/index.html: [[full name]] is not filled in");
  });

  test("with a placeholder in static/ too", async () => {
    await expect(build(PAGE, { "static/legal.html": "[[name]]" })).rejects.toThrow("static/legal.html: [[name]] is not filled in");
  });

  test.each(['@import url("https://fonts.example.net/a.css");', "body{background:url(//cdn.example.net/a.png)}"])("is refused with styles from another host: %s", async (css) => {
    await expect(build(inHead('<link rel="stylesheet" href="./a.css">'), { "site/a.css": css })).rejects.toThrow("is on another host");
  });

  test("is refused with a page the server could never send", async () => {
    await expect(build(PAGE, { "site/api/index.html": PAGE })).rejects.toThrow("/api/index.html can never be served");
  });

  test("is refused with a file in static/ that has a page's name", async () => {
    await expect(build(PAGE, { "static/index.html": PAGE })).rejects.toThrow("static/index.html: a page has that name");
  });

  test("puts nothing of static/ where browsers keep files for a year", async () => {
    await expect(build(PAGE, { "static/assets/a.css": "a{}" })).rejects.toThrow("static/assets/a.css: assets/ is for the build's own files");
  });
});

test("a copy of the folder builds alone", async () => {
  const copy = join(root, "copy");
  for (const part of ["app.toml", "package.json", "scripts", "site", "src", "static"]) await cp(join(APP, part), join(copy, part), { recursive: true });
  const child = Bun.spawn([process.execPath, "run", "build"], { cwd: copy, stdout: "ignore", stderr: "inherit" });
  expect(await child.exited).toBe(0);
});
