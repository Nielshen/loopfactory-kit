# Your portal, your look

The portal is a template: you copy it, then it is yours. This page says what
to change for your own name, logo, colours and pages, for people and coding
agents alike, and what a later update does with it. All paths are in your
copy of [`templates/portal`](../templates/portal/README.md).

| You want | You change |
|---|---|
| your name | `name` in `web/src/brand.ts`, and `<title>` in `web/index.html` |
| your logo | a square picture in `web/public/`, and `LOGO` in `web/src/brand.ts` |
| your colours, round corners, fonts | variables in `web/src/index.css` |
| a page of your own | `web/src/navigation.ts`, `web/src/router.ts`, `web/src/console.tsx` |

## Name and logo

Put the logo into `web/public/logo.svg` and name it in `web/src/brand.ts`:

```ts
export const LOGO: `/${string}` | undefined = '/logo.svg';
```

It is shown as it is, in light and dark, so give it a background of its own
or colours that can be seen on both. For the browser's tab add this to
`web/index.html`:

```html
<link rel="icon" href="/logo.svg" />
```

## Colours

Every colour is a variable, and every screen uses the variables alone. Write
your own **after the import** of `tokens.css` in `web/src/index.css`, for
light and for dark:

```css
:root {
  --primary: #0b6b53;
  --ring: #0b6b53;
  --accent: #dcf1ea;
  --accent-foreground: #0a5a46;
}
@media (prefers-color-scheme: dark) {
  :root:not(.light) {
    --primary: #8fdcc4;
    --primary-foreground: #0f1525;
    --ring: #8fdcc4;
    --accent: #16392f;
    --accent-foreground: #a9e6d3;
  }
}
.dark {
  --primary: #8fdcc4;
  --primary-foreground: #0f1525;
  --ring: #8fdcc4;
  --accent: #16392f;
  --accent-foreground: #a9e6d3;
}
```

The dark ones stand there twice because a person can choose dark on a light
device. The variables, each with its meaning, are in the
[tokens' README](../packages/tokens/README.md); the round corners are
`--radius` and `--radius-card`, the fonts `--font-sans` and `--font-heading`.

Then run the test that reads your colours:

```sh
bun run --cwd web test src/tokens.test.ts
```

It fails when a text would be hard to read on its background (WCAG, 4.5 to 1
for text, 3 to 1 for lines and signs) and names the pair. Change the colour,
not the test.

**Leave green, amber and red what they are.** `--ok`, `--warn` and `--bad`
say how an app is doing. A brand colour near one of them belongs into the
logo, not on buttons.

## Pages of your own

An entry in `web/src/navigation.ts` puts your page into the navigation, a
route in `web/src/router.ts` gives it an address, and `web/src/console.tsx`
shows your screen there. An entry appears once the session lists its feature.

## What an update does

`lf-kit update` brings a newer template and keeps what you changed. Where
both sides changed the same lines it marks the place and leaves the choice to
you. The server's protected core is the one part that is not yours to
change: sign-in, sessions and what may be asked of the platform.
`lf-kit verify` says whether it is as the kit made it.

Look at your changes with made-up data, without a server:

```sh
bun run --cwd web dev:ui
```
