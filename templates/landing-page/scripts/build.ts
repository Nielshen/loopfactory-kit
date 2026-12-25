/**
 * Builds `site/` and `static/` into `dist/`: the pages with their styles and
 * scripts bundled, what search engines and previews read, and a compressed
 * copy of every text file for `src/kit/web.ts` to send. `{{name}}` and the like
 * in a page are the places for what `src/brand.ts` says.
 */
import { readdir, rm } from "node:fs/promises";
import { join, posix } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { type Brand, brand, textsOf } from "../src/brand.ts";
import { loadPages } from "../src/server.ts";

/** Other hosts the pages may load from, such as `https://cdn.example.com`. Each needs its line in `csp` too (src/server.ts). */
const OTHER_HOSTS: readonly string[] = [];

const TEXT = /\.(?:html|css|js|svg|txt|xml|json|webmanifest)$/;
/** What a person still has to fill in: `[[name and address]]`. */
const PLACEHOLDER = /\[\[[^\]]+\]\]/g;
/** JSON-LD, the one script that may stand in a page. */
const JSON_LD = /(<script\b[^>]*\btype=["']?application\/ld\+json[^>]*>[^]*?<\/script\b[^>]*>)/i;
/** The place of a text from `src/brand.ts`: `{{imprint.town}}`. */
const TOKEN = /\{\{\s*([^{}]*?)\s*\}\}/g;
/** Links that only name an address. A browser contacts the host of any other, already for `preconnect`. */
const ONLY_NAMES = ["canonical", "alternate", "author", "license", "me", "next", "prev", "help", "search", "bookmark", "privacy-policy", "terms-of-service"];
/** The addresses in a `srcset`: each up to a space or the comma that ends it. */
const SRCSET = /([^\s,](?:\S*[^\s,])?)(?:\s+[\d.]+[wxh])*\s*(?:,|$)/g;
const FOREIGN_IN_CSS = /(?:url\(\s*|@import\s*)["']?((?:https?:)?\/\/[^"')\s;]+)/gi;

/** The hosts of `[network] public` in `app.toml`. */
const hostsOf = (appToml: string) => (Bun.TOML.parse(appToml) as { network?: { public?: string[] } }).network?.public ?? [];

/** `https://` and the first of them, once each is a host of your own. */
export function originOf(appToml: string): string {
  const hosts = hostsOf(appToml);
  if (hosts.length === 0) throw new Error("[network] public in app.toml names no host");
  for (const host of hosts) {
    if (!/^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z][a-z\d-]*$/i.test(host)) throw new Error(`app.toml: ${JSON.stringify(host)} is no host, such as www.example.com`);
    if (/(?:^|\.)example\.(?:com|net|org)$/i.test(host)) throw new Error(`app.toml: ${host} is an example; put your own host there`);
  }
  return `https://${hosts[0]}`;
}

export async function buildSite(root: string, outDir = join(root, "dist"), who: Brand = brand): Promise<{ files: string[]; placeholders: string[] }> {
  const appToml = await Bun.file(join(root, "app.toml")).text();
  // A closed site has no address that anybody could be sent to.
  const origin = who.open ? originOf(appToml) : "http://localhost:8080";
  const pages = (await filesIn(join(root, "site"))).filter((path) => path.endsWith(".html"));
  const files = await bundle(join(root, "site"), pages);

  const problems: string[] = [];
  // The host is what makes a site public, so it comes with the switch and not before.
  if (!who.open && hostsOf(appToml).length > 0) problems.push(`app.toml: [network] public names ${hostsOf(appToml).join(", ")}, but open is false in src/brand.ts`);
  const email = who.contact.email.trim();
  if (email !== "" && !/^[^\s@?&:#<>]+@[^\s@?&:#<>]+$/.test(email)) problems.push(`src/brand.ts: contact.email is no address: ${email}`);
  const listed: string[] = [];
  const placeholders: string[] = [];
  for (const path of await filesIn(join(root, "static"))) {
    // Below assets/ browsers keep a file for a year, so its name must change with its content.
    if (files.has(path) || path.startsWith("assets/")) problems.push(`static/${path}: ${path.startsWith("assets/") ? "assets/ is for the build's own files" : "a page has that name"}`);
    const file = Bun.file(join(root, "static", path));
    files.set(path, file);
    if (/\.(?:html|txt)$/.test(path)) for (const [placeholder] of (await file.text()).matchAll(PLACEHOLDER)) placeholders.push(`static/${path}: ${placeholder}`);
    if (path.endsWith(".html")) for (const [token] of (await file.text()).matchAll(TOKEN)) problems.push(`static/${path}: ${token} is filled in below site/ alone`);
  }
  for (const [path, file] of files) {
    if (!path.endsWith(".css")) continue;
    for (const [, url] of (await file.text()).replace(/\/\*[^]*?\*\//g, "").matchAll(FOREIGN_IN_CSS)) if (isForeign(URL.parse(url!, origin), origin)) problems.push(`${path}: ${foreign(url!)}`);
  }
  if (!who.open && files.has("robots.txt")) problems.push("static/robots.txt: while open is false in src/brand.ts, the build writes it");
  // Written below, unless static/ has them; a page may link them.
  const hasSitemap = files.has("sitemap.xml");
  // Crawlers may read a closed site too: only so do they learn of its `noindex`.
  if (!files.has("robots.txt")) files.set("robots.txt", new Blob([`User-agent: *\nAllow: /\n${who.open ? `\nSitemap: ${origin}/sitemap.xml\n` : ""}`]));
  if (!hasSitemap) files.set("sitemap.xml", new Blob());
  for (const page of pages) {
    const { html, problems: found, isListed } = finish(page, filled(page, await files.get(page)!.text(), who), origin, files);
    files.set(page, new Blob([html]));
    problems.push(...found.map((problem) => `site/${page}: ${problem}`));
    if (isListed) listed.push(addressOf(page, origin));
    for (const [placeholder] of html.matchAll(PLACEHOLDER)) placeholders.push(`site/${page}: ${placeholder}`);
    // Half of one, such as `[[What it does`. JSON has such brackets of its own.
    const rest = html.split(JSON_LD).filter((_, i) => i % 2 === 0).join("").replace(PLACEHOLDER, "");
    if (who.open) for (const [bracket] of rest.matchAll(/\[\[|\]\]/g)) problems.push(`site/${page}: a ${bracket} is left`);
  }
  // An imprint without a name must not go public.
  if (who.open) problems.push(...placeholders.map((each) => `${each} is not filled in`));
  if (problems.length > 0) throw new Error(problems.join("\n"));

  const urls = listed.map((url) => `  <url><loc>${escaped(url)}</loc></url>\n`).join("");
  if (!hasSitemap) files.set("sitemap.xml", new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}</urlset>\n`]));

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
  await loadPages(outDir, who);
  return { files: [...files.keys()].sort(), placeholders };
}

/**
 * Puts what `src/brand.ts` says into the page, and `[[imprint.town]]` for what is
 * still empty there. An element with `data-field="imprint.vatId"` goes when that is
 * `null`, one with `data-draft` once the site is open. While it is closed, the page
 * says `noindex`, whatever it says itself.
 *
 * Give such an element its end tag, also where HTML does without, as after a `<p>`:
 * else it takes along all that follows in its parent.
 */
function filled(page: string, source: string, who: Brand): string {
  const texts = textsOf(who);
  const textOf = (field: string): string | null => {
    const text = texts.get(field);
    if (text === undefined) throw new Error(`site/${page}: src/brand.ts has no ${field}`);
    return text === "" ? `[[${field}]]` : text;
  };
  const kept = new HTMLRewriter()
    .on("[data-field]", {
      element(element) {
        if (textOf(element.getAttribute("data-field")!) === null) element.remove();
        else element.removeAttribute("data-field");
      },
    })
    .on("[data-draft]", {
      element(element) {
        if (who.open) element.remove();
        else element.removeAttribute("data-draft");
      },
    })
    .transform(source);
  const fill = (part: string, isLeft: RegExp, escape: (text: string) => string) => {
    if (isLeft.test(part.replace(TOKEN, ""))) throw new Error(`site/${page}: a {{ or }} is left; a text from src/brand.ts stands as {{name}}`);
    return part.replace(TOKEN, (_, field: string) => {
      const text = textOf(field);
      if (text === null) throw new Error(`site/${page}: ${field} is null in src/brand.ts, so its element needs data-field="${field}"`);
      return escape(text);
    });
  };
  // Every second part is JSON-LD: there }} ends two objects, and a text stands in a JSON string.
  const inJson = (text: string) => JSON.stringify(text).slice(1, -1).replaceAll("<", "\\u003c");
  const parts = kept.split(JSON_LD);
  const html = parts.map((part, i) => (i % 2 === 1 ? fill(part, /\{\{/, inJson) : fill(part, /\{\{|\}\}/, Bun.escapeHTML))).join("");
  if (who.open) return html;
  return new HTMLRewriter()
    .on('meta[name="robots" i]', { element: (element) => void element.remove() })
    .on("head", { element: (element) => void element.append('<meta name="robots" content="noindex, nofollow">', { html: true }) })
    .transform(html);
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

/** `imprint/index.html` is asked for as `/imprint/`. */
const addressOf = (page: string, origin: string) => `${origin}/${page.replace(/(^|\/)index\.html$/, "$1").split("/").map(encodeURIComponent).join("/")}`;
const escaped = (text: string) => text.replaceAll("&", "&amp;");
const isForeign = (url: URL | null, origin: string) => url !== null && url.protocol !== "data:" && url.origin !== origin && !OTHER_HOSTS.includes(url.origin);
const foreign = (url: string) => `${url} is on another host, which would learn of every visitor; keep a copy in site/ or static/`;

/** Adds the canonical address and the preview's data, and names what a browser or a search engine would stumble over. */
function finish(page: string, source: string, origin: string, files: Map<string, Blob>): { html: string; problems: string[]; isListed: boolean } {
  const url = addressOf(page, origin);
  const problems: string[] = [];
  /** What the page says itself, and the build then does not add. */
  const own = new Set<string>();
  let [lang, title, description, isListed, isInSitemap] = ["", "", "", true, true];

  /** The full address; notes one that leads to no file of ours or, of what the browser loads, to another host. */
  const absolute = (value: string, isLoaded: boolean): string => {
    const target = URL.parse(value, url);
    if (target === null) return problems.push(`${value} is no address`), value;
    if (isLoaded && isForeign(target, origin)) problems.push(foreign(value));
    if (target.origin !== origin) return target.href;
    try {
      const path = decodeURIComponent(target.pathname).slice(1);
      if (!files.has(path === "" || path.endsWith("/") ? `${path}index.html` : path)) problems.push(`${value} leads to no file`);
    } catch {
      problems.push(`${value} is no address`);
    }
    return target.href;
  };

  const checked = new HTMLRewriter()
    .on("html", { element: (element) => void (lang = element.getAttribute("lang") ?? "") })
    .on("head > title", { text: (chunk) => void (title += chunk.text) })
    .on('meta[name="description"]', { element: (element) => void (description = element.getAttribute("content") ?? "") })
    .on('meta[name="robots"]', { element: (element) => void (isListed &&= !/\b(?:noindex|none)\b/i.test(element.getAttribute("content") ?? "")) })
    .on('meta[property="og:image"]', { element: (element) => void element.setAttribute("content", absolute(element.getAttribute("content") ?? "", false)) })
    .on("meta[property], meta[name]", { element: (element) => void own.add(element.getAttribute("property") ?? element.getAttribute("name") ?? "") })
    .on('link[rel="canonical"]', {
      element(element) {
        own.add("canonical");
        // The sitemap names the other page alone.
        isInSitemap &&= absolute(element.getAttribute("href") ?? "", false) === url;
      },
    })
    .on("base", { element: () => void problems.push("<base> changes where every other address leads: remove it") })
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
    .on("*", {
      element(element) {
        if (element.removed) return;
        const { tagName } = element;
        const rels = (element.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
        const isOnlyNamed = tagName === "a" || tagName === "area" || (tagName === "link" && rels.every((rel) => ONLY_NAMES.includes(rel)));
        let alternate: string | undefined;
        for (const [name, value] of element.attributes) {
          if (name.startsWith("on")) problems.push(`${name}="..." is a script in the HTML: it belongs in a file`);
          else if (name === "srcset" || name === "imagesrcset") for (const [, each] of value.matchAll(SRCSET)) absolute(each!, true);
          else if (name === "href" && tagName !== "base") {
            const href = absolute(value, !isOnlyNamed);
            if (tagName === "link" && element.hasAttribute("hreflang")) alternate = href;
          } else if (["src", "poster", "data", "xlink:href"].includes(name)) absolute(value, true);
          // An endpoint of the app's own is no file, so only another host is noted.
          else if ((name === "action" || name === "formaction") && isForeign(URL.parse(value, url), origin)) problems.push(foreign(value));
        }
        // Search engines want the languages of a page as full addresses.
        if (alternate !== undefined) element.setAttribute("href", alternate);
      },
    })
    .transform(source);

  if (lang === "") problems.push('<html> has no lang, such as <html lang="en">');
  if (title.trim() === "") problems.push("the page has no <title>");
  if (isListed && description.trim() === "") problems.push('the page has no <meta name="description">');

  // Title and description come as they stand in the HTML, so only a quote could end the attribute.
  const meta = (property: string, content: string) => `<meta property="${property}" content="${content.trim().replaceAll('"', "&quot;")}">`;
  const tags = {
    canonical: `<link rel="canonical" href="${escaped(url)}">`,
    "og:type": meta("og:type", "website"),
    "og:url": meta("og:url", escaped(url)),
    "og:title": meta("og:title", title),
    "og:description": meta("og:description", description),
    "twitter:card": `<meta name="twitter:card" content="${own.has("og:image") ? "summary_large_image" : "summary"}">`,
  };
  const added = Object.entries(tags).flatMap(([name, tag]) => (own.has(name) ? [] : [tag])).join("");
  const html = isListed ? new HTMLRewriter().on("head", { element: (element) => void element.append(added, { html: true }) }).transform(checked) : checked;
  return { html, problems, isListed: isListed && isInSitemap };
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
    if (placeholders.length > 0) console.log(`to fill in before the site is opened (src/brand.ts, site/):\n${placeholders.join("\n")}`);
  } catch (error) {
    console.error(`landing-page build: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
