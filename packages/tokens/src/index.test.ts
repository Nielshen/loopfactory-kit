import { expect, test } from 'bun:test';
import { colors, type ColorName } from './index.ts';
import { renderCss, renderJson } from './render.ts';

test('every alias names a colour and carries its values', () => {
  for (const token of Object.values(colors)) {
    if (!('alias' in token)) continue;
    const target = colors[token.alias as ColorName];
    expect(target).toBeDefined();
    expect([token.light, token.dark]).toEqual([target.light, target.dark]);
  }
});

const pkg = new URL('../', import.meta.url);

test('tokens.css and tokens.json match the source (run `bun run tokens:build`)', async () => {
  expect(await Bun.file(new URL('tokens.css', pkg)).text()).toBe(renderCss());
  expect(await Bun.file(new URL('tokens.json', pkg)).text()).toBe(renderJson());
});

test("the site's tokens.css is the package's copy", async () => {
  expect(await Bun.file(new URL('../../site/tokens.css', pkg)).text()).toBe(renderCss());
});

test('the CSS sets every colour in light, in dark by media query and in .dark', () => {
  const css = renderCss();
  for (const name of Object.keys(colors)) {
    expect(css.match(new RegExp(`--${name}:`, 'g'))?.length).toBe(3);
  }
  expect(css).toContain('@media (prefers-color-scheme: dark)');
  // color-scheme follows the theme, so form controls and scrollbars match before any script runs.
  expect(css.match(/color-scheme: (light|dark);/g)).toEqual(['color-scheme: light;', 'color-scheme: dark;', 'color-scheme: dark;']);
  expect(css).toContain('.dark {');
});
