import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cp, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildStaticSite, staticDir } from "./build.ts";
import { PAGE_BUDGET } from "./rules.ts";

const template = join(import.meta.dir, "..");
let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "static-site-")));
  for (const path of ["app.toml", "src", "static"]) await cp(join(template, path), join(root, path), { recursive: true });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const write = (path: string, text: string) => Bun.write(join(root, path), text);
const read = (path: string) => Bun.file(join(root, path)).text();
const setDir = (dir: string) => write("app.toml", `schema = 1\nkind = "static"\n[static]\ndir = ${JSON.stringify(dir)}\n`);
const css = (files: string[]) => files.find((path) => path.endsWith(".css")) ?? "(no css)";

async function addToPage(html: string): Promise<void> {
  await write("src/index.html", (await read("src/index.html")).replace("</main>", `${html}</main>`));
}

describe("the output directory", () => {
  test("is dist/ in the starter, and by default", async () => {
    expect((await buildStaticSite(root)).outDir).toBe(join(root, "dist"));
    expect(staticDir('schema = 1\nkind = "static"\n')).toBe("dist");
  });

  test("follows [static] dir in app.toml", async () => {
    await setDir("public");
    expect((await buildStaticSite(root)).outDir).toBe(join(root, "public"));
    expect(await read("public/index.html")).toContain("<!doctype html>");
    expect(await Bun.file(join(root, "dist/index.html")).exists()).toBe(false);
  });

  test.each(["", " ", ".", "/", "..", "../other", "src", "SRC", "src/sub", "static", "scripts", "node_modules/x", ".git"])(
    "is refused before anything is deleted: %p",
    async (dir) => {
      await setDir(dir);
      await expect(buildStaticSite(root)).rejects.toThrow("static-site build refused");
      expect(await Bun.file(join(root, "src/index.html")).exists()).toBe(true);
    },
  );

  test("must be a string", () => {
    expect(() => staticDir("[static]\ndir = 1\n")).toThrow("must be a string");
  });

  test.each(["app.toml", "package.json", "docs"])("%p is refused, because the build did not make it", async (dir) => {
    await write("package.json", "{}");
    await write("docs/notes.md", "mine");
    await setDir(dir);
    await expect(buildStaticSite(root)).rejects.toThrow("static-site build refused");
    expect(await read("package.json")).toBe("{}");
    expect(await read("docs/notes.md")).toBe("mine");
  });

  test("a link does not lead the build out of the project", async () => {
    const outside = await realpath(await mkdtemp(join(tmpdir(), "static-site-outside-")));
    try {
      await Bun.write(join(outside, "out/keep.txt"), "mine");
      await symlink(outside, join(root, "web"));
      for (const dir of ["web/out", "web/new", "web"]) {
        await setDir(dir);
        await expect(buildStaticSite(root)).rejects.toThrow("static-site build refused");
      }
      expect(await Bun.file(join(outside, "out/keep.txt")).text()).toBe("mine");
      await symlink(join(root, "src"), join(root, "pages"));
      await setDir("pages/new");
      await expect(buildStaticSite(root)).rejects.toThrow("must not be in src/");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("holds no file of an earlier build, and a failed build leaves it alone", async () => {
    await buildStaticSite(root);
    await write("dist/old.html", "old");
    await addToPage('<img src="./missing.png" alt="">');
    await expect(buildStaticSite(root)).rejects.toThrow("missing.png");
    expect(await read("dist/old.html")).toBe("old");

    await cp(join(template, "src"), join(root, "src"), { recursive: true });
    await buildStaticSite(root);
    expect(await Bun.file(join(root, "dist/old.html")).exists()).toBe(false);
  });
});

describe("assets/", () => {
  test("holds the page's files under a content hash, and nothing else has one", async () => {
    const { files } = await buildStaticSite(root);
    expect(files).toEqual([expect.stringMatching(/^assets\/index-[a-z0-9]{8}\.css$/), "index.html", "robots.txt"]);
    expect(await read("dist/index.html")).toContain(`href="/${css(files)}"`);
    expect(await read("dist/index.html")).not.toContain("<script");
  });

  test("a changed file gets a new name, an unchanged one keeps it", async () => {
    const first = css((await buildStaticSite(root)).files);
    expect(css((await buildStaticSite(root)).files)).toBe(first);
    await write("src/styles.css", `${await read("src/styles.css")}\nh2 { color: red; }\n`);
    expect(css((await buildStaticSite(root)).files)).not.toBe(first);
  });

  test("a changed image renames the stylesheet that loads it", async () => {
    const image = (byte: number) => Bun.write(join(root, "src/big.png"), new Uint8Array(200_000).fill(byte));
    await write("src/styles.css", "body { background: url(./big.png); }\n");
    await image(1);
    const first = (await buildStaticSite(root)).files.filter((path) => path.startsWith("assets/"));
    await image(2);
    const second = (await buildStaticSite(root)).files.filter((path) => path.startsWith("assets/"));
    expect(first).toHaveLength(2);
    expect(second.filter((path) => first.includes(path))).toEqual([]);
  });

  test("scripts are bundled and linked from every page", async () => {
    await write("src/app.ts", "document.title = 'x' as string;\n");
    await write("src/docs/index.html", '<!doctype html><html lang="en"><title>Docs</title><script type="module" src="../app.ts"></script>');
    const { files } = await buildStaticSite(root);
    const script = files.find((path) => path.endsWith(".js"));
    expect(script).toMatch(/^assets\/index-[a-z0-9]{8}\.js$/);
    expect(await read("dist/docs/index.html")).toContain(`src="/${script}"`);
  });

  test.each(["static/assets/logo.svg", "static/Assets/logo.svg", "src/assets/page.html"])("refuses %p, which has no hash", async (path) => {
    await write(path, "x");
    await expect(buildStaticSite(root)).rejects.toThrow("has no content hash");
  });
});

describe("static/", () => {
  test("keeps names, dot directories included", async () => {
    await write("static/.well-known/security.txt", "Contact: https://site.example.com/\n");
    await write("static/favicon.ico", "icon");
    await write("src/index.html", (await read("src/index.html")).replace("</head>", '<link rel="icon" href="/favicon.ico"></head>'));
    expect((await buildStaticSite(root)).files).toEqual(expect.arrayContaining([".well-known/security.txt", "favicon.ico"]));
    expect(await read("dist/index.html")).toContain('href="/favicon.ico"');
  });

  test.each(["static/.env", "src/.drafts/a.html", "static/.well-known/.env", "static/.git/config"])("refuses %p, which would be public", async (path) => {
    await write(path, "x");
    await expect(buildStaticSite(root)).rejects.toThrow("would be public");
  });

  test("a missing file in a srcset fails the build", async () => {
    await write("static/a.png", "x");
    await addToPage('<img src="/a.png" srcset="/a.png 1x, /b.png 2x, https://images.example.com/c.png 3x" alt="">');
    await expect(buildStaticSite(root)).rejects.toThrow("index.html: /b.png");
    await write("static/b.png", "x");
    await buildStaticSite(root);
  });

  test("is optional", async () => {
    await rm(join(root, "static"), { recursive: true });
    expect((await buildStaticSite(root)).files).not.toContain("robots.txt");
  });

  test("a page's link to a file nobody provides fails the build", async () => {
    await addToPage('<img src="/logo.svg" alt="">');
    await expect(buildStaticSite(root)).rejects.toThrow("index.html: /logo.svg");
  });

  test("must not replace a page", async () => {
    await write("static/index.html", "x");
    await expect(buildStaticSite(root)).rejects.toThrow("both src/ and static/");
  });
});

describe("a page", () => {
  const head = async (html: string) => write("src/index.html", (await read("src/index.html")).replace("</head>", `${html}</head>`));

  test.each([
    '<script src="https://cdn.example.com/a.js"></script>',
    '<script src="//cdn.example.com/a.js"></script>',
    '<link rel="stylesheet" href="https://fonts.example.com/css?family=A">',
    '<link rel="preconnect" href="https://fonts.example.com">',
    '<style>@import "https://fonts.example.com/a.css";</style>',
    '<style>@import/**/"https://fonts.example.com/a.css";</style>',
    String.raw`<style>@\69mport "https://fonts.example.com/a.css";</style>`,
    '<noscript><link rel="stylesheet" href="https://fonts.example.com/a.css"></noscript>',
    '<script type="module">import { a } from "https://cdn.example.com/a.js"; a();</script>',
    '<script type="importmap">{ "imports": { "a": "https://cdn.example.com/a.js" } }</script>',
    '<svg><script href="https://cdn.example.com/a.js"></script></svg>',
    '<svg><script xlink:href="https://cdn.example.com/a.js"></script></svg>',
  ])("does not load from another host: %p", async (html) => {
    await head(html);
    await expect(buildStaticSite(root)).rejects.toThrow("from another host");
  });

  test.each(['@import url("https://fonts.example.com/a.css");', "@font-face { font-family: A; src: url(//fonts.example.com/a.woff2); }"])(
    "nor do its styles: %p",
    async (css) => {
      await write("src/styles.css", css);
      await expect(buildStaticSite(root)).rejects.toThrow("from another host");
    },
  );

  test.each(["src/app.ts", "static/app.js", "static/app.mjs"])("nor does the script %p", async (path) => {
    await write(path, 'import { a } from "https://cdn.example.com/a.js";\na();\n');
    if (path.startsWith("src/")) await head('<script type="module" src="./app.ts"></script>');
    await expect(buildStaticSite(root)).rejects.toThrow("from another host");
  });

  test("in static/ is checked as well, and stays as it is", async () => {
    const page = '<!doctype html><html lang="en"><title>A</title><script src="/a.js"></script></html>\n';
    await write("static/a.js", "");
    await write("static/a.html", page);
    // What a search engine asks for, to see who owns the site.
    await write("static/proof.html", "site-verification: 1234\n");
    await buildStaticSite(root);
    expect(await read("dist/a.html")).toBe(page);
    await write("static/a.html", page.replace("/a.js", "https://cdn.example.com/a.js"));
    await expect(buildStaticSite(root)).rejects.toThrow("a.html: loads https://cdn.example.com/a.js from another host");
  });

  test.each(['<base href="https://cdn.example.com/">', '<iframe title="A" srcdoc="&lt;script src=x&gt;"></iframe>'])("cannot hide what it loads: %p", async (html) => {
    await head(html);
    await expect(buildStaticSite(root)).rejects.toThrow("index.html: ");
  });

  test("may load images from another host, and name one in a comment or a string", async () => {
    await write(
      "static/more.css",
      '/* from https://example.com/ url(https://fonts.example.com/a.woff2) @import "https://example.com/a.css"; */\n' +
        'body { background: url("https://images.example.com/a.png"); }\nq::before { content: "/*"; }\n',
    );
    await write("static/a.js", 'export const text = \'import a from "https://example.com/a.js"\';\n');
    await buildStaticSite(root);
  });

  test("may name another host where nothing is loaded", async () => {
    await head('<link rel="canonical" href="https://site.example.com/">');
    await addToPage('<a href="https://example.com/">Example</a>');
    await buildStaticSite(root);
  });

  test("with an address that is none is named", async () => {
    await addToPage('<img src="/100%.png" alt="">');
    await expect(buildStaticSite(root)).rejects.toThrow("index.html: /100%.png is no valid address");
    await cp(join(template, "src"), join(root, "src"), { recursive: true });
    await write("static/a.html", '<img src="100%.png" alt="">');
    await expect(buildStaticSite(root)).rejects.toThrow("a.html: 100%.png is no valid address");
    await rm(join(root, "static/a.html"));
    await write("static/b.html", '<script src="https://[x"></script>');
    await expect(buildStaticSite(root)).rejects.toThrow("b.html: https://[x is no valid address");
  });

  test("may keep a lazy image in noscript, but not a missing one", async () => {
    await write("static/a.png", "x");
    await addToPage('<noscript><img src="/a.png" alt=""></noscript>');
    await buildStaticSite(root);
    await addToPage('<noscript><img src="/gone.png" alt=""></noscript>');
    await expect(buildStaticSite(root)).rejects.toThrow("index.html: /gone.png");
  });

  test("needs a language, a title and a text for each image", async () => {
    await write("src/a.html", '<!doctype html><title> </title><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">');
    const failed = buildStaticSite(root);
    await expect(failed).rejects.toThrow("a.html: <html> has no lang");
    await expect(failed).rejects.toThrow("a.html: the page has no <title>");
    await expect(failed).rejects.toThrow("a.html: an image has no alt text");
  });

  test("stays within its budget, lazy images aside", async () => {
    await Bun.write(join(root, "static/big.jpg"), new Uint8Array(PAGE_BUDGET));
    await addToPage('<img src="/big.jpg" alt="" loading="lazy">');
    // The browser fetches these when a visitor plays them, or not at all.
    await addToPage('<video preload="none" src="/big.jpg"></video><audio controls><source src="/big.jpg"></audio>');
    await write("src/index.html", (await read("src/index.html")).replace("</head>", '<link rel="alternate" href="/big.jpg"></head>'));
    await buildStaticSite(root);
    const page = await read("src/index.html");
    await addToPage('<video autoplay muted><source src="/big.jpg"></video>');
    await expect(buildStaticSite(root)).rejects.toThrow(`the budget is ${PAGE_BUDGET}`);
    await write("src/index.html", page);
    await addToPage('<img src="/big.jpg" alt="">');
    await expect(buildStaticSite(root)).rejects.toThrow(`the budget is ${PAGE_BUDGET}`);
  });
});

test("a site without index.html is refused", async () => {
  await rm(join(root, "src/index.html"));
  await expect(buildStaticSite(root)).rejects.toThrow("index.html is missing");
});

test("links to other sites are left alone", async () => {
  await addToPage('<img src="https://images.example.com/a.png" alt=""><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="">');
  await buildStaticSite(root);
  expect(await read("dist/index.html")).toContain('src="https://images.example.com/a.png"');
});
