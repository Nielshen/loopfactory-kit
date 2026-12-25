/**
 * Builds `site/` and `static/` into `dist/`: the pages with their styles and
 * scripts bundled, what search engines and previews read, and a compressed
 * copy of every text file for `src/kit/web.ts` to send.
 */
import { readdir, rm } from "node:fs/promises";
import { join, posix } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const TEXT = /\.(?:html|css|js|svg|txt|xml|json|webmanifest)$/;
/** What a person still has to fill in: `[[name and address]]`. */
const PLACEHOLDER = /\[\[[^\]]+\]\]/g;

/** `https://` and the first host of `[network] public` in `app.toml`. */
export function originOf(appToml: string): string {
  const { network } = Bun.TOML.parse(appToml) as { network?: { public?: string[] } };
  const host = network?.public?.[0];
  if (host === undefined) throw new Error("[network] public in app.toml names no host");
  return `https://${host}`;
}

export async function buildSite(root: string, outDir = join(root, "dist")): Promise<{ files: string[]; placeholders: string[] }> {
  const origin = originOf(await Bun.file(join(root, "app.toml")).text());
  const pages = (await filesIn(join(root, "site"))).filter((path) => path.endsWith(".html"));
  const files = await bundle(join(root, "site"), pages);

  const problems: string[] = [];
  const listed: string[] = [];
  const placeholders: string[] = [];
  for (const path of await filesIn(join(root, "static"))) {
    // Below assets/ browsers keep a file for a year, so its name must change with its content.
    if (files.has(path) || path.startsWith("assets/")) problems.push(`static/${path}: ${path.startsWith("assets/") ? "assets/ is for the build's own files" : "a page has that name"}`);
    files.set(path, Bun.file(join(root, "static", path)));
  }
  for (const page of pages) {
    const { html, problems: found, isListed } = finish(page, await files.get(page)!.text(), origin, files);
    files.set(page, new Blob([html]));
    problems.push(...found.map((problem) => `site/${page}: ${problem}`));
    if (isListed) listed.push(`${origin}/${addressOf(page)}`);
    for (const [placeholder] of html.matchAll(PLACEHOLDER)) placeholders.push(`site/${page}: ${placeholder}`);
  }
  // An imprint without a name must not go public; the template's own host never does.
  if (!origin.endsWith(".example.com")) problems.push(...placeholders.map((each) => `${each} is not filled in`));
  if (problems.length > 0) throw new Error(problems.join("\n"));

  if (!files.has("robots.txt")) files.set("robots.txt", new Blob([`User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`]));
  const urls = listed.map((url) => `  <url><loc>${url}</loc></url>\n`).join("");
  files.set("sitemap.xml", new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}</urlset>\n`]));

  // The empty scripts Bun adds to pages without any; no page names them any more.
  for (const [path, file] of files) if (path.startsWith("assets/") && file.size === 0) files.delete(path);

  await rm(outDir, { recursive: true, force: true });
  for (const [path, file] of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    await Bun.write(join(outDir, path), bytes);
    if (!TEXT.test(path)) continue;
    const br = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
    const gz = gzipSync(bytes, { level: 9 });
    if (br.length < bytes.length) await Bun.write(join(outDir, `${path}.br`), br);
    if (gz.length < bytes.length) await Bun.write(join(outDir, `${path}.gz`), gz);
  }
  return { files: [...files.keys()].sort(), placeholders };
}

/** Bundles the pages; what they load gets a content hash in its name. */
async function bundle(dir: string, pages: string[]): Promise<Map<string, Blob>> {
  const built = await Bun.build({
    entrypoints: pages.map((page) => join(dir, page)),
    root: dir,
    target: "browser",
    minify: true,
    publicPath: "/",
    // `/favicon.svg` and the like come from static/ and keep their name.
    external: ["/*"],
    naming: { entry: "[dir]/[name].[ext]", chunk: "assets/[name]-[hash].[ext]", asset: "assets/[name]-[hash].[ext]" },
    throw: false,
  });
  if (!built.success) throw new Error(built.logs.map(String).join("\n"));
  return new Map(built.outputs.map((file) => [posix.normalize(file.path), file]));
}

/** `imprint/index.html` is asked for as `imprint/`. */
const addressOf = (page: string) => page.replace(/(^|\/)index\.html$/, "$1");

/** Adds the canonical address and the preview's data, and names what a browser or a search engine would stumble over. */
function finish(page: string, source: string, origin: string, files: Map<string, Blob>): { html: string; problems: string[]; isListed: boolean } {
  const url = `${origin}/${addressOf(page)}`;
  const problems: string[] = [];
  let [lang, title, description, isListed, hasImage] = ["", "", "", true, false];

  /** The full address; notes one that leads to no file of ours. */
  const absolute = (value: string): string => {
    const target = URL.parse(value, url);
    if (target === null) return problems.push(`${value} is no address`), value;
    if (target.origin === origin) {
      const path = decodeURIComponent(target.pathname).slice(1);
      if (!files.has(path === "" || path.endsWith("/") ? `${path}index.html` : path)) problems.push(`${value} leads to no file`);
    }
    return target.href;
  };

  const checked = new HTMLRewriter()
    .on("html", { element: (element) => void (lang = element.getAttribute("lang") ?? "") })
    .on("head > title", { text: (chunk) => void (title += chunk.text) })
    .on('meta[name="description"]', { element: (element) => void (description = element.getAttribute("content") ?? "") })
    .on('meta[name="robots"]', { element: (element) => void (isListed &&= !/noindex/i.test(element.getAttribute("content") ?? "")) })
    .on('meta[property="og:image"]', {
      element(element) {
        hasImage = true;
        element.setAttribute("content", absolute(element.getAttribute("content") ?? ""));
      },
    })
    .on("img:not([alt])", { element: (element) => void problems.push(`${element.getAttribute("src") ?? "an image"} has no alt text (alt="" if it is decoration)`) })
    // The page's policy refuses all of these, and only the browser's console would say so.
    .on("style, [style]", { element: () => void problems.push("a style in the HTML: it belongs in a .css file") })
    .on("script", {
      element(element) {
        const src = element.getAttribute("src");
        // Bun adds an empty one to a page without scripts.
        if (src !== null && files.get(src.slice(1))?.size === 0) element.remove();
        else if (src === null && element.getAttribute("type") !== "application/ld+json") problems.push("a script in the HTML: it belongs in a file");
      },
    })
    .on("a[href], link[href], [src]", {
      element(element) {
        if (element.removed) return;
        const name = element.hasAttribute("src") ? "src" : "href";
        const value = element.getAttribute(name) ?? "";
        const href = absolute(value);
        const isLoaded = name === "src" || /stylesheet|icon|preload|manifest/.test(element.getAttribute("rel") ?? "");
        if (isLoaded && href.startsWith("http") && !href.startsWith(`${origin}/`)) problems.push(`${value} comes from another host; keep a copy in site/ or static/`);
        // Search engines want the languages of a page as full addresses.
        if (element.tagName === "link" && element.hasAttribute("hreflang")) element.setAttribute("href", href);
      },
    })
    .transform(source);

  if (lang === "") problems.push('<html> has no lang, such as <html lang="en">');
  if (title.trim() === "") problems.push("the page has no <title>");
  if (isListed && description.trim() === "") problems.push('the page has no <meta name="description">');

  // Both texts come as they stand in the HTML, so only a quote could end the attribute.
  const meta = (property: string, content: string) => `<meta property="${property}" content="${content.trim().replaceAll('"', "&quot;")}">`;
  const added = [
    `<link rel="canonical" href="${url}">`,
    meta("og:type", "website"),
    meta("og:url", url),
    meta("og:title", title),
    meta("og:description", description),
    `<meta name="twitter:card" content="${hasImage ? "summary_large_image" : "summary"}">`,
  ].join("");
  const html = isListed ? new HTMLRewriter().on("head", { element: (element) => void element.append(added, { html: true }) }).transform(checked) : checked;
  return { html, problems, isListed };
}

async function filesIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => !entry.isDirectory() && entry.name !== ".DS_Store");
  return files.map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1)).sort();
}

if (import.meta.main) {
  try {
    const { files, placeholders } = await buildSite(join(import.meta.dir, ".."));
    console.log(`built ${files.length} files: ${files.join(", ")}`);
    if (placeholders.length > 0) console.log(`to fill in before the page gets its own host:\n${placeholders.join("\n")}`);
  } catch (error) {
    console.error(`landing-page build: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
