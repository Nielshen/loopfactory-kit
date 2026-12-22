import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cp, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildStaticSite, staticDir } from "./build.ts";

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

  test("holds no file of an earlier build, and a failed build leaves it alone", async () => {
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
    await write("src/docs/index.html", '<!doctype html><title>Docs</title><script type="module" src="../app.ts"></script>');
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

test("a site without index.html is refused", async () => {
  await rm(join(root, "src/index.html"));
  await expect(buildStaticSite(root)).rejects.toThrow("index.html is missing");
});

test("links to other sites are left alone", async () => {
  await addToPage('<img src="https://images.example.com/a.png" alt=""><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="">');
  await buildStaticSite(root);
  expect(await read("dist/index.html")).toContain('src="https://images.example.com/a.png"');
});
