import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSite } from "../scripts/build.ts";
import { copyApp, HOST, opened } from "../scripts/testing.ts";
import { type Brand, brand, textsOf } from "./brand.ts";
import { createApp, loadPages } from "./server.ts";

const APP = join(import.meta.dir, "..");
/** Not the site's own, or not written by a person; and the two that may hold the name: the README, and app.toml with the host. */
const SKIPPED = /^(?:node_modules|dist|\.git|bun\.lock|README\.md|app\.toml)(?:\/|$)/;
const closed: Brand = { ...opened, open: false };

let root = "";
let count = 0;
beforeAll(async () => void (root = await mkdtemp(join(tmpdir(), "landing-page-brand-"))));
afterAll(() => rm(root, { recursive: true, force: true }));

/** The name in any case, also with a blank or a hyphen in it. */
const nameIn = (name: string) => new RegExp([...name.replace(/[\s_-]/g, "")].map(RegExp.escape).join("[\\s_-]?"), "i");

type Change = readonly [path: string, change: (text: string) => string];
/** Builds the site, with a file of it changed, and gives every built file with its text. */
async function build(who: Brand, change?: Change): Promise<Map<string, string>> {
  const dir = await copyApp(join(root, String(count++)), who);
  if (change !== undefined) {
    const file = Bun.file(join(dir, change[0]));
    await Bun.write(file, change[1]((await file.exists()) ? await file.text() : ""));
  }
  const { files } = await buildSite(dir, undefined, who);
  return new Map(await Promise.all(files.map(async (path) => [path, await Bun.file(join(dir, "dist", path)).text()] as const)));
}
const lastDist = () => join(root, String(count - 1), "dist");
/** A page of the test's own in place of the first one, so that it does not matter what that says. */
const firstPage = (body: string, head = ""): Change => ["site/index.html", () => `<!doctype html><html lang="en"><head><title>T</title><meta name="description" content="D">${head}</head><body>${body}</body></html>`];
const publicAt = (...hosts: string[]): Change => ["app.toml", () => `[network]\npublic = ${JSON.stringify(hosts)}`];
const sourceOf = (path: string) => Bun.file(join(APP, "site", path)).text();
const pagesOf = (files: Map<string, string>) => [...files].filter(([path]) => path.endsWith(".html"));

// A name that is an everyday word is in the texts too: then compare without them.
test.skipIf(brand.name === "")("what src/brand.ts says stands in no other file", async () => {
  const files = (await readdir(APP, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(APP.length + 1));
  const name = nameIn(brand.name);
  const texts = [...textsOf(brand).values()].filter((text) => text !== null && text !== "") as string[];
  const wrong: string[] = [];
  for (const path of files) {
    if (SKIPPED.test(path) || path === "src/brand.ts") continue;
    const text = await Bun.file(join(APP, path)).text();
    if (name.test(path) || name.test(text) || texts.some((each) => text.includes(each))) wrong.push(path);
  }
  expect(wrong).toEqual([]);
});

test("a new name is on every page, and what it holds cannot end an element", async () => {
  for (const [path, html] of pagesOf(await build(opened))) expect([path, html]).toEqual([path, expect.stringContaining("Smith &amp; &lt;Sons&gt;")]);
});

describe("a closed site", () => {
  test("says noindex on every page and with every answer, and crawlers may read that", async () => {
    const files = await build(closed);
    for (const [path, html] of pagesOf(files)) expect([path, html.match(/<meta name="robots"[^>]*>/g)]).toEqual([path, ['<meta name="robots" content="noindex, nofollow">']]);
    expect(files.get("robots.txt")).toBe("User-agent: *\nAllow: /\n");
    expect(files.get("sitemap.xml")).not.toContain("<loc>");
    const app = createApp(await loadPages(lastDist(), closed), closed);
    for (const [path, init] of [["/"], ["/robots.txt"], ["/no-such-page"], ["/api/x"], ["/healthz"], ["/", { method: "POST" }]] as [string, RequestInit?][]) {
      expect([path, app(new Request(`http://localhost${path}`, init)).headers.get("x-robots-tag")]).toEqual([path, "noindex, nofollow"]);
    }
  });

  test("has no host, and neither a page nor a file opens it alone", async () => {
    await expect(build(closed, ["app.toml", (toml) => `${toml}[network]\npublic = ["www.shop.example"]\n`])).rejects.toThrow("app.toml: [network] public names www.shop.example, but open is false in src/brand.ts");
    await expect(build(closed, ["static/robots.txt", () => "User-agent: *\nDisallow: /\n"])).rejects.toThrow("static/robots.txt: while open is false");
    const own = await build(closed, firstPage("", '<meta name="Robots" content="index, follow">'));
    expect(own.get("index.html")!.match(/<meta name="robots"[^>]*>/gi)).toEqual(['<meta name="robots" content="noindex, nofollow">']);
  });

  test("calls its pages drafts, also with everything filled in, and shows what is missing", async () => {
    for (const [path] of pagesOf(await build(closed))) expect([path, await sourceOf(path)]).toEqual([path, expect.stringMatching(/\sdata-draft[\s>]/)]);
    const page = firstPage("<p data-draft>only a draft</p>");
    expect((await build(closed, page)).get("index.html")).toContain("<p>only a draft</p>");
    expect((await build(opened, page)).get("index.html")).not.toContain("only a draft");
    const files = await build({ ...closed, name: " " });
    for (const [path, html] of pagesOf(files)) expect([path, html]).toEqual([path, expect.stringContaining("[[name]]")]);
  });
});

describe("an open site", () => {
  test("says nothing of noindex or a draft", async () => {
    const files = await build(opened);
    expect(files.get("robots.txt")).toBe("User-agent: *\nAllow: /\n\nSitemap: https://www.shop.example/sitemap.xml\n");
    const robots = /<meta name="robots"/gi;
    for (const [path, html] of pagesOf(files)) {
      expect([path, /data-(?:draft|field)|class="draft"/.test(html)]).toEqual([path, false]);
      // A page may ask for noindex itself; the build adds none.
      expect([path, html.match(robots)?.length]).toEqual([path, (await sourceOf(path)).match(robots)?.length]);
    }
    const app = createApp(await loadPages(lastDist(), opened), opened);
    for (const path of ["/", "/healthz"]) expect(app(new Request(`http://localhost${path}`)).headers.has("x-robots-tag")).toBe(false);
  });

  test("needs a host and every text", async () => {
    await expect(build(opened, ["app.toml", () => "schema = 1"])).rejects.toThrow("[network] public in app.toml names no host");
    // First as the comment in app.toml has it.
    for (const host of ["[[your host, such as www.example.com]]", "https://www.shop.example", "*.shop.example", "www.shop.example/", "shop", ""]) {
      for (const hosts of [[host], [HOST, host]]) await expect(build(opened, publicAt(...hosts))).rejects.toThrow(`app.toml: ${JSON.stringify(host)} is no host`);
    }
    for (const host of ["www.example.com", "example.org"]) await expect(build(opened, publicAt(host))).rejects.toThrow(`app.toml: ${host} is an example`);
    for (const left of ["[[What it does", "What it does]]"]) await expect(build(opened, firstPage(left))).rejects.toThrow("site/index.html: a ");
    for (const email of ["see below?", "mailto:post@shop.example"]) await expect(build({ ...opened, contact: { ...opened.contact, email } })).rejects.toThrow(`contact.email is no address: ${email}`);
    await expect(build(opened, ["static/legal.html", () => "<p>{{name}}</p>"])).rejects.toThrow("static/legal.html: {{name}} is filled in below site/ alone");
    await expect(build({ ...opened, name: "" })).rejects.toThrow("site/index.html: [[name]] is not filled in");
  });
});

test("the imprint shows, in each language, everything that applies", async () => {
  const full: Brand = { ...opened, contact: { ...opened.contact, phone: "0123" }, imprint: { ...opened.imprint, vatId: "XX1" } };
  const applies = textsOf(brand);
  const texts = [...textsOf(full)].filter(([field]) => field !== "name" && applies.get(field) !== null);
  for (const [path, html] of pagesOf(await build(full))) {
    if (/(?:^|\/)(?:imprint|impressum)\//.test(path)) for (const [field, text] of texts) expect([path, field, html.includes(text!)]).toEqual([path, field, true]);
  }
});

describe("a text in a page", () => {
  const withText = (text: string, who = closed) => build(who, firstPage(text));

  test("goes with its element when it does not apply, and is not looked at again once it stands there", async () => {
    const line = '<p data-field="contact.phone">Phone: {{contact.phone}}</p>';
    expect((await withText(line)).get("index.html")).not.toContain("Phone");
    expect((await withText(line, { ...closed, contact: { ...closed.contact, phone: " {{name}} " } })).get("index.html")).toContain("<p>Phone: {{name}}</p>");
  });

  test("stands in JSON-LD as JSON has it, where }} may end two objects", async () => {
    const name = 'Smith & "Sons" </script>';
    const data = { "@type": "Organization", name: "{{name}}", address: { geo: { latitude: 1 } } };
    const html = (await withText(`<script type="application/ld+json">${JSON.stringify(data)}</script>`, { ...closed, name })).get("index.html")!;
    expect(JSON.parse(/<script[^>]*>([^]*?)<\/script>/.exec(html)![1]!)).toEqual({ ...data, name });
  });

  test("is escaped for HTML beside what only looks like a script", async () => {
    const html = (await withText('<p title="a <script>">x</p><p title="{{name}}">x</p><script type="application/ld+json">{"a":1}</script>', { ...closed, name: 'A & "B"' })).get("index.html")!;
    expect(html).toContain('<p title="A &amp; &quot;B&quot;">');
  });

  test.each([
    ["a brace too few", "{{name} is", "a {{ or }} is left"],
    ["a field that is not there", "{{imprint.city}}", "src/brand.ts has no imprint.city"],
    ["a text that does not apply", "{{imprint.vatId}}", 'needs data-field="imprint.vatId"'],
  ])("ends the build with %s", async (_, slip, reason) => {
    await expect(withText(slip)).rejects.toThrow(reason);
  });
});
