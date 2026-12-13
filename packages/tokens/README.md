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

## Change a token

Edit `src/index.ts`, run `bun run tokens:build` (writes `tokens.css`,
`tokens.json` and the landing page's copy in `site/`), then `bun run check`.
The tests hold every text colour at 4.5:1 or more on the surfaces it is used
on, in both themes, and fail when a generated file is out of date.

Pre-release and optional, like every package in this kit.
