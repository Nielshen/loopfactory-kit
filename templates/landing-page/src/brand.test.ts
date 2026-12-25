import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSite } from "../scripts/build.ts";
import { copyApp, opened } from "../scripts/testing.ts";
import { type Brand, brand, textsOf } from "./brand.ts";
import { createApp, loadPages } from "./server.ts";

const APP = join(import.meta.dir, "..");
/** Not the site's own, or not written by a person. */
const SKIPPED = /^(?:node_modules|dist|\.git|bun\.lock)(?:\/|$)/;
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
    await expect(build(closed, ["app.toml", (toml) => `${toml}[network]\npublic = ["www.example.org"]\n`])).rejects.toThrow("app.toml: [network] public names www.example.org, but open is false in src/brand.ts");
    await expect(build(closed, ["static/robots.txt", () => "User-agent: *\nDisallow: /\n"])).rejects.toThrow("static/robots.txt: while open is false");
    const own = await build(closed, ["site/index.html", (html) => html.replace("</title>", '</title><meta name="Robots" content="index, follow">')]);
    expect(own.get("index.html")!.match(/<meta name="robots"[^>]*>/gi)).toEqual(['<meta name="robots" content="noindex, nofollow">']);
  });

  test("calls its pages drafts, also with everything filled in, and shows what is missing", async () => {
    const page: Change = ["site/index.html", (html) => html.replace("<h1>", "<p data-draft>only a draft</p><h1>")];
    expect((await build(closed, page)).get("index.html")).toContain("<p>only a draft</p>");
    expect((await build(opened, page)).get("index.html")).not.toContain("only a draft");
    const files = await build({ ...closed, name: " " });
    for (const [path, html] of pagesOf(files)) expect([path, html]).toEqual([path, expect.stringContaining("[[name]]")]);
  });
});

describe("an open site", () => {
  test("says nothing of noindex or a draft", async () => {
    const files = await build(opened);
    expect(files.get("robots.txt")).toBe("User-agent: *\nAllow: /\n\nSitemap: https://www.example.org/sitemap.xml\n");
    for (const [path, html] of pagesOf(files)) expect([path, /data-(?:draft|field)|class="draft"/.test(html), path !== "404.html" && html.includes("noindex")]).toEqual([path, false, false]);
    const app = createApp(await loadPages(lastDist(), opened), opened);
    for (const path of ["/", "/healthz"]) expect(app(new Request(`http://localhost${path}`)).headers.has("x-robots-tag")).toBe(false);
  });

  test("needs a host and every text", async () => {
    await expect(build(opened, ["app.toml", () => "schema = 1"])).rejects.toThrow("[network] public in app.toml names no host");
    await expect(build({ ...opened, name: "" })).rejects.toThrow("site/index.html: [[name]] is not filled in");
  });
});

describe("a text in a page", () => {
  const withText = (text: string, who = closed) => build(who, ["site/index.html", (html) => html.replace("<h1>", `${text}<h1>`)]);

  test("goes with its element when it does not apply, and is not looked at again once it stands there", async () => {
    const line = '<p data-field="contact.phone">Phone: {{contact.phone}}</p>';
    expect((await withText(line)).get("index.html")).not.toContain("Phone");
    expect((await withText(line, { ...closed, contact: { ...closed.contact, phone: " {{name}} " } })).get("index.html")).toContain("<p>Phone: {{name}}</p>");
  });

  test.each([
    ["a brace too few", "{{name} is", "a {{ or }} is left"],
    ["a field that is not there", "{{imprint.city}}", "src/brand.ts has no imprint.city"],
    ["a text that does not apply", "{{imprint.vatId}}", 'needs data-field="imprint.vatId"'],
  ])("ends the build with %s", async (_, slip, reason) => {
    await expect(withText(slip)).rejects.toThrow(reason);
  });
});
