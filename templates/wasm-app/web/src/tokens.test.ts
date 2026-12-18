import { expect, test } from 'bun:test';
import { checkCss } from '@loopfactory/tokens/contrast';

// Colours are restyled by overriding the token variables in index.css. This
// holds every text and state pair to WCAG contrast (4.5:1 text, 3:1 UI) in
// every theme choice on a light and a dark device; see the tokens' README.
test("index.css's token overrides keep their contrast", async () => {
  const { failures, unchecked } = checkCss(await Bun.file(new URL('./index.css', import.meta.url)).text());
  expect(failures.map((f) => f.message)).toEqual([]);
  // An override the check cannot follow (a scoped selector, another media query) fails too.
  expect(unchecked).toEqual([]);
});
