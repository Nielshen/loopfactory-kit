# landing-page

A small website from its own pod: Bun serves the built files from memory. There is
no framework and no runtime package. Visitors and crawlers get the whole text as
HTML, without JavaScript.

```sh
bun install        # types and TypeScript, for the check only
bun run dev        # builds, then http://localhost:8080; start it again after a change of a page
bun run check      # types and tests
bun run build      # site/ and static/ into dist/
```

## After copying it

1. **Who you are,** in `src/brand.ts` alone: the name, the contact and the imprint.
   The build writes them into every page. For another name, change it there; a test
   finds the old one in any other file but this README and `app.toml`. Delete that test if your name
   is an everyday word or part of one.
2. **The texts** in `site/`. What stands in `[[ ]]` is a sample to replace. `site/imprint/index.html` is the page `/imprint/`.
3. **The privacy page:** fill in what stands in `[[ ]]`. It says that there are no
   cookies, no counting and nothing from other companies. Change it when that changes.
4. **The app's name** `landing-page` in `package.json` and `src/server.ts`. Take one
   without the site's name in it, so that it stays when that changes.
5. **The picture for previews,** if you want one: a PNG of 1200 x 630 in `static/`, and
   `<meta property="og:image" content="/preview.png">` in the head of each page.

**Making it public** is one switch, `open` in `src/brand.ts`. While it is `false`, the
build refuses a host in `app.toml`, every page and answer says `noindex`, and what has
`data-draft` stands on the pages: they call themselves drafts. A page you add needs
such a line too. Before you set it to
`true`, have somebody read the imprint and the privacy page who knows the law of your
country; they are a start, not legal advice. The build then refuses what is left in
`[[ ]]` and wants `[network] public` in `app.toml`. The first host there is the site's
address: the build writes it into the canonical links, the previews and the sitemap.

For one language only, delete `site/de/` or move it up, with the links to the other
language and the `hreflang` lines.

## What is where

| | |
|---|---|
| `site/` | the pages, and the styles, scripts and images they load. These go to `assets/` with a hash in the name, and browsers keep them for a year |
| `static/` | files that keep their name, such as `favicon.svg`. Browsers ask for them again each time. A `robots.txt` here replaces the built one: name the sitemap in it |
| `src/brand.ts` | the name, the contact, the imprint, and the switch that makes the site public |
| `scripts/build.ts` | the build. At `filled` it says what `{{name}}`, `data-field` and `data-draft` do in a page |
| `src/server.ts` | the server: the files, `/healthz`, a clean end on `SIGTERM` |
| `src/kit/web.ts` | the kit's code, the same as in `bun-app`, whose README describes it under "Web files". Leave it alone |

## What the build does

- It adds the canonical link and the preview's data (`og:`, `twitter:card`) to each
  page, from its `<title>` and description, and writes `sitemap.xml` and `robots.txt`.
  What a page or `static/` has already stays. A page with
  `<meta name="robots" content="noindex">` gets none of it.
- It puts a Brotli and a gzip copy beside every text file.
- It stops at a page without title, description or `lang`, an image without `alt`, a
  link that leads to no file, a style or script in the HTML, what the server would
  refuse at its start, and what the HTML or the styles load from another host. What a
  script loads it does not see: there the server's content security policy stops it.
  Nor does it look into `srcdoc`, a `refresh` in a `<meta>` or a `javascript:` link.
- To load from another host all the same, add it to `OTHER_HOSTS` in `scripts/build.ts`
  and to `csp` of `loadWeb` in `src/server.ts`. That host then learns of every visitor,
  and the privacy page must say so.

Of the names with a dot only `static/.well-known/` is served.

## Its size

Measured with this template's own pages on arm64 Linux, in a container with one
processor and 256 MB:

| | |
|---|---|
| Image, compressed | 72.8 MB, all but 0.05 MB of it Bun's base image, which every app on Bun shares |
| Memory after 200 requests | 34 MB, of which 4 MB are the server's own and the rest is Bun's program file |
| From the start of the process to the first answer | about 0.02 s |

## Not here

- **A form.** It needs an endpoint and a database: start from `bun-app`, which serves pages too.
- **No pod at all.** `static-site` is for a platform that serves the files itself.
  `site/` is its `src/`, but its build adds no canonical link, preview data or sitemap.
