import { describe, expect, test } from 'bun:test';
import { colors, colorValue, THEMES, type ColorName, type Theme } from './index.ts';
import { renderCss, renderJson } from './render.ts';

function channel(hex: string, at: number): number {
  const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2 relative luminance of an opaque #rrggbb colour. */
function luminance(hex: string): number {
  expect(hex).toMatch(/^#[0-9a-f]{6}$/);
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Text colour on the surfaces it is used on. */
const TEXT_PAIRS: readonly [ColorName, readonly ColorName[]][] = [
  ['foreground', ['background', 'card', 'muted', 'secondary', 'accent', 'agent-tint']],
  ['background', ['foreground']],
  ['card', ['foreground']],
  ['card-foreground', ['card']],
  ['popover-foreground', ['popover']],
  ['primary', ['background', 'card']],
  ['primary-foreground', ['primary']],
  ['secondary-foreground', ['secondary']],
  ['muted-foreground', ['background', 'card', 'muted', 'agent-tint']],
  ['accent-foreground', ['accent']],
  ['destructive-foreground', ['destructive']],
  ['destructive', ['background', 'card']],
  ['ok', ['ok-soft', 'card', 'background']],
  ['warn', ['warn-soft', 'card', 'background']],
  ['bad', ['bad-soft', 'card', 'background']],
  ['info', ['info-soft', 'card', 'background']],
  ['agent', ['agent-soft', 'agent-tint', 'card', 'background']],
];

describe.each(THEMES.map((t) => [t] as [Theme]))('%s theme', (theme) => {
  for (const [text, grounds] of TEXT_PAIRS) {
    for (const ground of grounds) {
      test(`${text} on ${ground} reaches 4.5:1`, () => {
        expect(contrast(colorValue(text, theme), colorValue(ground, theme))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  test('the focus ring reaches 3:1 on every surface', () => {
    for (const ground of ['background', 'card', 'muted', 'accent'] as const) {
      expect(contrast(colorValue('ring', theme), colorValue(ground, theme))).toBeGreaterThanOrEqual(3);
    }
  });
});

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
  expect(css).toContain('.dark {');
});
