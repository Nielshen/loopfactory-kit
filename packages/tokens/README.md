# @loopfactory/tokens

The Loopfactory design tokens, colour direction **Loop-Teal**: colours with
shadcn/ui names plus the state tokens `ok`, `warn`, `bad`, `info` and
`agent` (each with a `-soft` ground), radii, spacing, sizes and system font
stacks.

**Why it is a package:** customers style their portals with exactly these
names, so the names are a contract that must stay compatible across
customers. The values are only the starting point: a customer overrides any
variable in its own CSS.

## Use

```css
@import "@loopfactory/tokens/tokens.css";
```

```ts
import { colors, colorValue } from '@loopfactory/tokens';
colorValue('primary', 'dark'); // '#7cc4ae'
```

`tokens.json` holds the same tokens for design tools.

Light is the default. Dark applies with `prefers-color-scheme: dark`, or
with `class="dark"` on any element; `class="light"` on `<html>` forces light.
Each theme sets `color-scheme`, so form controls and scrollbars follow it.

## Contrast

`PAIRS` in `src/contrast.ts` lists every colour on the grounds it is drawn
on: text at 4.5:1 (WCAG 1.4.3), the focus ring and status dots at 3:1
(1.4.11). Large text would need only 3:1, but every text token is also used
at body size, so text pairs are held to 4.5:1. `border`, `input` and
`agent-ring` are decorative and in no pair; a new colour must join a pair or
that list.

### Check an override

The templates restyle in `web/src/index.css` and run this in their
`check` (`web/src/tokens.test.ts`):

```ts
import { checkCss } from '@loopfactory/tokens/contrast';

const { failures, unchecked } = checkCss(await Bun.file('src/index.css').text());
// failures: each pair below its minimum, with the mode, the values and the ratio
// unchecked: colour overrides the check cannot place
```

`checkCss` applies the CSS on top of `tokens.css` the way the browser
applies it to `<html>`, in every theme choice (System, Hell, Dunkel) on a
light and on a dark device. It follows rules on `html`, `:root`, `.light`
and `.dark`, inside `@media (prefers-color-scheme: …)` and `@layer`, with
specificity, order, `!important` and `var()`; all layers count as one,
below unlayered rules. A colour override anywhere else (a scoped selector,
a class of your own on `<html>`, another media query, nesting, Tailwind's
`@theme`) and an `@import` of your own stylesheet are returned in
`unchecked`, and the templates fail on them.

`checkOverrides({ light: { primary: '#1f5a4e' } })` checks values given in
TS, per theme; an alias such as `card-foreground` follows its target.

Values may be hex, `rgb()`, `hsl()`, `oklab()`, `oklch()`, `white`,
`black`, `transparent` or `var()` of those. Anything else, such as a named
colour, `color-mix()` or `light-dark()`, fails as unreadable. Colours
outside sRGB are clipped, so the ratio is close to the browser's, not exact.

### Override both dark selectors

The tokens set dark twice: in `@media (prefers-color-scheme: dark)` on
`:root:not(.light)`, and on `.dark` for the Dunkel choice. A light override
on `:root` alone also wins over `.dark`, which weighs the same and comes
earlier, so Dunkel on a light device would show the light value; the check
reports that. Override a colour in all three places:

```css
:root { --primary: #1f5a4e; }
@media (prefers-color-scheme: dark) { :root:not(.light) { --primary: #86cdb8; } }
.dark { --primary: #86cdb8; }
```

## Change a token

Edit `src/index.ts`, run `bun run tokens:build` (writes `tokens.css`,
`tokens.json` and the landing page's copy in `site/`), then `bun run check`.
The tests hold every pair in `tokens.json` to its minimum in both themes,
and fail when a generated file is out of date.

Pre-release and optional, like every package in this kit.
