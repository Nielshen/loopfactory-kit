/** What every built page must keep to. A page that breaks a rule fails the build. */

/**
 * Bytes a page loads when it opens: itself, its styles, scripts and images,
 * without images marked `loading="lazy"` and what styles or scripts load in
 * turn. Uncompressed, as the platform sends files.
 */
export const PAGE_BUDGET = 500_000;

const ORIGIN = "http://site.invalid";
/** Links that make the browser contact the host they name. `canonical` and the like do not. */
const LOADING = ["stylesheet", "preload", "modulepreload", "prefetch", "preconnect", "dns-prefetch", "icon", "apple-touch-icon", "manifest"];

export interface Page {
  /** Without the empty script Bun adds to a page that has none. */
  html: string;
  /** Files the page names that are not in the output: a 404 on the site. */
  missing: string[];
  problems: string[];
}

/** Checks a page against the files of the output, all paths below its root. */
export function checkPage(page: string, source: string, files: Map<string, Blob>): Page {
  const missing: string[] = [];
  const problems: string[] = [];
  const loaded = new Set([page]);
  let lang = "";
  let title = "";
  const rewriter = new HTMLRewriter()
    .on("html", { element: (element) => void (lang = element.getAttribute("lang") ?? "") })
    .on("title", { text: (chunk) => void (title += chunk.text) })
    .on("img:not([alt])", {
      element: (element) => void problems.push(`an image has no alt text (alt="" if it is decoration): ${element.getAttribute("src") ?? ""}`),
    })
    .on("*", {
      element(element) {
        const isLink = element.tagName === "link";
        const single = isLink ? ["href"] : ["src", "poster"];
        const values = [
          ...single.map((name) => ({ value: element.getAttribute(name), opens: true })),
          ...["srcset", "imagesrcset"].flatMap((name) => srcsetUrls(element.getAttribute(name) ?? "").map((value) => ({ value, opens: false }))),
        ];
        const rels = (element.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
        const contacts = element.tagName === "script" || (isLink && rels.some((rel) => LOADING.includes(rel)));
        for (const { value, opens } of values) {
          if (value === null) continue;
          const url = new URL(value, `${ORIGIN}/${page}`);
          if (url.origin !== ORIGIN) {
            if (contacts && url.protocol.startsWith("http")) problems.push(foreign(value));
            continue;
          }
          const path = decodeURIComponent(url.pathname).slice(1);
          const name = path === "" || path.endsWith("/") ? `${path}index.html` : path;
          const file = files.get(name);
          if (file === undefined) missing.push(`${page}: ${value}`);
          else if (element.tagName === "script" && file.size === 0) element.remove();
          else if (opens && element.getAttribute("loading") !== "lazy") loaded.add(name);
        }
      },
    });
  const html = rewriter.transform(source);
  if (lang.trim() === "") problems.push('<html> has no lang, which screen readers need: <html lang="en">');
  if (title.trim() === "") problems.push("the page has no <title>");
  for (const [, css = ""] of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) problems.push(...foreignInCss(css));
  const bytes = [...loaded].reduce((sum, path) => sum + (files.get(path)?.size ?? 0), 0);
  if (bytes > PAGE_BUDGET) problems.push(`loads ${bytes} bytes when it opens; the budget is ${PAGE_BUDGET} (PAGE_BUDGET in scripts/rules.ts)`);
  return { html, missing, problems: problems.map((problem) => `${page}: ${problem}`) };
}

/** Everything a stylesheet loads from another host: `@import` and `url()`, fonts included. */
export function foreignInCss(css: string): string[] {
  return [...css.matchAll(/(?:url\(\s*|@import\s*)["']?((?:https?:)?\/\/[^"')\s;]+)/gi)].map((match) => foreign(match[1]!));
}

function foreign(url: string): string {
  return `loads ${url} from another host, which then learns of every visitor; keep a copy in src/ or static/`;
}

/** The addresses in a `srcset`: each up to a space or the comma that ends it. */
function srcsetUrls(value: string): string[] {
  return [...value.matchAll(/([^\s,](?:\S*[^\s,])?)(?:\s+[\d.]+[wxh])*\s*(?:,|$)/g)].map((match) => match[1]!);
}
