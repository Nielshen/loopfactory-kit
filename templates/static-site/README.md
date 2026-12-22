# static-site

A small static site without runtime dependencies and without pods. The
platform serves the built files from object storage.

## What is inside

- `app.toml`: `kind = "static"` with `[static] dir = "dist"` and `spa = false`.
- `src/`: the pages and everything they load. Each `.html` file becomes a page.
- `static/`: files that keep their name, such as `robots.txt`, `favicon.ico` or
  `.well-known/`. Pages link them with a leading `/`. Any other dot name, such
  as `.env`, fails the build, because it would be public.
- `scripts/build.ts`: the build, with Bun's bundler and no dependencies.
- `scripts/rules.ts`: what each page must keep to, and the size budget.

## The build

- It writes into the directory `[static] dir` names, the one the platform
  uploads. It empties that directory first, and refuses one whose files it did
  not make: an empty `.static-site-build` marks its own. The platform publishes
  no dot names except `.well-known/`, so the mark stays out.
- Styles, scripts and images that pages in `src/` load go to `assets/` with a
  content hash in the name. The platform serves `/assets/` as immutable, so
  browsers do not ask for these files again. The build refuses any other file there.
- The build fails for a page, in `src/` or `static/`, that
  - loads a file the output does not have,
  - loads a script, style or font from another host, which would learn of every
    visitor (`scripts/rules.ts`),
  - has `<base>` or a frame with `srcdoc`, which would hide what it loads,
  - has no `lang`, no `<title>` or an image without `alt`,
  - loads more than 500,000 bytes when it opens (`PAGE_BUDGET`).
- It reads tags, `@import`, `@font-face` and the imports of scripts. It does not
  see what a script loads when it runs or what a frame shows, and it allows
  images, video and frames from other hosts. Only a Content Security Policy
  stops everything else.
- The same commit must always build the same files: the platform never changes a
  release once it is uploaded, and refuses a second build that differs.

An unknown path is a 404. Set `spa = true` only for an app with client-side
routes: unknown paths then answer 200 with `index.html`. A missing file below
`/assets/` is a 404 either way.

## Commands

```sh
bun run build      # emit the site into [static] dir
bun test           # test the build
bun run typecheck  # strict TypeScript check
```
