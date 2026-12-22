/** What every built page must keep to. A page that breaks a rule fails the build. */

/**
 * Bytes a page loads when it opens: itself, its styles, scripts and images.
 * Not counted: images marked `loading="lazy"`, what styles or scripts load in
 * turn, and video and audio without `autoplay` or `preload="auto"`.
 * Uncompressed, as the platform sends files.
 */
export const PAGE_BUDGET = 500_000;

const ORIGIN = "http://site.invalid";
/** Links that make the browser contact the host they name. `canonical` and the like do not. */
const LOADING = ["stylesheet", "preload", "modulepreload", "prefetch", "preconnect", "dns-prefetch", "icon", "apple-touch-icon", "manifest"];
/** `type` of a script that runs; others, such as `application/ld+json`, are data. */
const RUNS = ["", "module", "text/javascript", "application/javascript"];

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
  const inline: { kind: string; text: string }[] = [];
  const collect = { text: (chunk: { text: string }) => void (inline.at(-1)!.text += chunk.text) };
  let lang = "";
  let title = "";
  let mediaLoads = false;
  const rewriter = new HTMLRewriter()
    .on("html", { element: (element) => void (lang = element.getAttribute("lang") ?? "") })
    .on("title", { text: (chunk) => void (title += chunk.text) })
    .on("img:not([alt])", {
      element: (element) => void problems.push(`an image has no alt text (alt="" if it is decoration): ${element.getAttribute("src") ?? ""}`),
    })
    .on("base", { element: () => void problems.push("<base> changes where every other address leads, so nothing here could be checked; remove it") })
    .on("iframe[srcdoc]", { element: () => void problems.push("a frame with srcdoc is a page nobody checks; make it a page of its own and use src") })
    .on("style", { element: () => void inline.push({ kind: "css", text: "" }), ...collect })
    // To the parser its content is text, as it is to a browser that runs scripts.
    .on("noscript", { element: () => void inline.push({ kind: "html", text: "" }), ...collect })
    .on("script", { element: (element) => void inline.push({ kind: (element.getAttribute("type") ?? "").trim().toLowerCase(), text: "" }), ...collect })
    .on("*", {
      element(element) {
        const tag = element.tagName;
        const isMedia = tag === "video" || tag === "audio";
        if (isMedia) mediaLoads = element.hasAttribute("autoplay") || ["", "auto"].includes(element.getAttribute("preload") ?? "metadata");
        const rels = (element.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
        const linkLoads = tag === "link" && rels.some((rel) => LOADING.includes(rel));
        // A script inside an SVG names its file with href.
        const single = { link: ["href"], script: ["src", "href", "xlink:href"] }[tag] ?? ["src", "poster"];
        const opens = (name: string): boolean => {
          if (tag === "link") return linkLoads;
          if (name === "src" && (isMedia || tag === "source")) return mediaLoads;
          return name !== "srcset" && element.getAttribute("loading") !== "lazy";
        };
        const values = [
          ...single.map((name) => ({ value: element.getAttribute(name), opens: opens(name) })),
          ...["srcset", "imagesrcset"].flatMap((name) => srcsetUrls(element.getAttribute(name) ?? "").map((value) => ({ value, opens: false }))),
        ];
        for (const { value, opens } of values) {
          if (value === null) continue;
          const url = URL.parse(value, `${ORIGIN}/${page}`);
          if (url === null) {
            problems.push(`${value} is no valid address`);
            continue;
          }
          if (url.origin !== ORIGIN) {
            if ((tag === "script" || linkLoads) && url.protocol.startsWith("http")) problems.push(foreign(value));
            continue;
          }
          const path = decoded(url.pathname)?.slice(1);
          if (path === undefined) {
            problems.push(`${value} is no valid address: write a "%" in a file name as "%25"`);
            continue;
          }
          const name = path === "" || path.endsWith("/") ? `${path}index.html` : path;
          const file = files.get(name);
          if (file === undefined) missing.push(`${page}: ${value}`);
          else if (tag === "script" && file.size === 0) element.remove();
          else if (opens) loaded.add(name);
        }
      },
    });
  const html = rewriter.transform(source);
  // A file that proves who owns the site is often one line of text, no page.
  if (/<!doctype|<html/i.test(source)) {
    if (lang.trim() === "") problems.push('<html> has no lang, which screen readers need: <html lang="en">');
    if (title.trim() === "") problems.push("the page has no <title>");
  }
  for (const { kind, text } of inline) {
    if (kind === "css") problems.push(...foreignInCss(text));
    else if (kind === "html") {
      const inner = checkPage(page, text, new Map([...files, [page, new Blob()]]));
      missing.push(...inner.missing);
      problems.push(...inner.problems.map((problem) => problem.slice(page.length + 2)));
    }
    else if (kind === "importmap") problems.push(...[...text.matchAll(/"((?:https?:)?\/\/[^"]+)"/gi)].map((match) => foreign(match[1]!)));
    else if (RUNS.includes(kind)) problems.push(...foreignInScript(text));
  }
  const bytes = [...loaded].reduce((sum, path) => sum + (files.get(path)?.size ?? 0), 0);
  if (bytes > PAGE_BUDGET) problems.push(`loads ${bytes} bytes when it opens; the budget is ${PAGE_BUDGET} (PAGE_BUDGET in scripts/rules.ts)`);
  return { html, missing, problems: problems.map((problem) => `${page}: ${problem}`) };
}

/** The styles and fonts a stylesheet loads from another host. Its images may, as those of a page. */
export function foreignInCss(source: string): string[] {
  // Comments go, strings stay: one may hold the start of a comment.
  const css = unescaped(source).replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\*[\s\S]*?(?:\*\/|$)/g, (_, text?: string) => text ?? " ");
  const imports = css.matchAll(/@import\s*(?:url\(\s*)?["']?((?:https?:)?\/\/[^"')\s;]+)/gi);
  const fonts = [...css.matchAll(/@font-face\s*\{([^}]*)\}/gi)].flatMap(([, face = ""]) => [...face.matchAll(/url\(\s*["']?((?:https?:)?\/\/[^"')\s]+)/gi)]);
  return [...imports, ...fonts].map((match) => foreign(match[1]!));
}

/** The modules a script imports from another host, as far as it names them in plain text. */
export function foreignInScript(source: string): string[] {
  try {
    const imports = new Bun.Transpiler({ loader: "js" }).scanImports(source);
    return imports.filter(({ path }) => /^(?:https?:)?\/\//i.test(path)).map(({ path }) => foreign(path));
  } catch {
    // Not a module, so it has no import statement either.
    return [];
  }
}

/** CSS may write any letter as its number: `@\69mport`. */
function unescaped(css: string): string {
  return css.replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex: string) => String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff)));
}

function decoded(path: string): string | undefined {
  try {
    return decodeURIComponent(path);
  } catch {
    return undefined;
  }
}

function foreign(url: string): string {
  return `loads ${url} from another host, which then learns of every visitor; keep a copy in src/ or static/`;
}

/** The addresses in a `srcset`: each up to a space or the comma that ends it. */
function srcsetUrls(value: string): string[] {
  return [...value.matchAll(/([^\s,](?:\S*[^\s,])?)(?:\s+[\d.]+[wxh])*\s*(?:,|$)/g)].map((match) => match[1]!);
}
