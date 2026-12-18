import { describe, expect, test } from 'bun:test';
import { checkCss, checkOverrides, checkPalette, contrastRatio, DECORATIVE, PAIRS } from './contrast.ts';
import { colors, THEMES, type ColorName, type Theme } from './index.ts';

const where = (failures: readonly { mode: string; fore: string; ground: string }[]) =>
  failures.map((f) => `${f.mode}: ${f.fore} on ${f.ground}`);

describe('the tokens', () => {
  test('every pair in tokens.json meets its minimum in light and dark', async () => {
    const json = (await Bun.file(new URL('../tokens.json', import.meta.url)).json()) as {
      color: { tokens: { name: ColorName; value: Record<Theme, string> }[] };
    };
    const byName = new Map(json.color.tokens.map((t) => [t.name, t.value]));
    for (const theme of THEMES) {
      const palette = {} as Record<ColorName, string>;
      for (const [name, value] of byName) {
        const alias = /^\{(.+)\}$/.exec(value[theme])?.[1] as ColorName | undefined;
        palette[name] = alias === undefined ? value[theme] : (byName.get(alias)?.[theme] ?? 'unset');
      }
      expect(checkPalette(palette, theme).map((f) => f.message)).toEqual([]);
    }
  });

  test('the tokens pass without overrides, in every theme choice on either device', () => {
    expect(checkOverrides().map((f) => f.message)).toEqual([]);
    expect(checkCss('')).toEqual({ failures: [], unchecked: [] });
  });

  test('every colour with a meaning is in a pair, and no pair is listed twice', () => {
    const paired = new Set(PAIRS.flatMap((p) => [p.fore, p.ground]));
    const names = Object.keys(colors) as ColorName[];
    expect(names.filter((n) => !paired.has(n) && !DECORATIVE.includes(n))).toEqual([]);
    expect(DECORATIVE.filter((n) => paired.has(n) || !names.includes(n))).toEqual([]);
    const keys = PAIRS.map((p) => `${p.fore} on ${p.ground}`);
    expect(keys.length).toBe(new Set(keys).size);
  });

  test('text pairs need 4.5:1, the focus ring and status dots 3:1', () => {
    expect(PAIRS.find((p) => p.fore === 'muted-foreground' && p.ground === 'card')?.kind).toBe('text');
    expect(PAIRS.find((p) => p.fore === 'ring' && p.ground === 'card')?.kind).toBe('ui');
    expect(PAIRS.find((p) => p.fore === 'bad' && p.ground === 'warn-soft')?.kind).toBe('ui');
  });
});

describe('contrastRatio', () => {
  test('reads hex, rgb(), hsl(), oklab(), oklch() and the keywords', () => {
    expect(contrastRatio('#fff', '#000')).toBeCloseTo(21, 5);
    expect(contrastRatio('rgb(255 255 255)', 'black')).toBeCloseTo(21, 5);
    expect(contrastRatio('rgba(255, 255, 255, 1)', 'rgb(0% 0% 0%)')).toBeCloseTo(21, 5);
    expect(contrastRatio('hsl(0 0% 100%)', 'hsla(120, 50%, 0%, 1)')).toBeCloseTo(21, 5);
    expect(contrastRatio('oklch(1 0 0)', 'oklab(0 0 0)')).toBeCloseTo(21, 2);
    expect(contrastRatio('white', '#777777')).toBeCloseTo(4.48, 2);
    // The light primary, written as oklch.
    expect(contrastRatio('oklch(48.7% 0.0745 174.5)', '#ffffff')).toBeCloseTo(contrastRatio('#2c6e5f', '#ffffff') ?? 0, 0);
  });

  test('draws a translucent text colour over its ground', () => {
    expect(contrastRatio('rgb(0 0 0 / 50%)', '#fff')).toBeCloseTo(contrastRatio('#808080', '#fff') ?? 0, 1);
    expect(contrastRatio('#00000080', '#fff')).toBeCloseTo(contrastRatio('rgb(0 0 0 / 0.5)', '#fff') ?? 0, 1);
    expect(contrastRatio('transparent', '#fff')).toBeCloseTo(1, 5);
  });

  test('refuses what it cannot read and a translucent ground', () => {
    for (const value of ['red', 'color-mix(in oklab, red, blue)', 'light-dark(#fff, #000)', '#12345', 'rgb(1 2)', 'var(--x)']) {
      expect(contrastRatio(value, '#fff')).toBeNull();
    }
    expect(contrastRatio('#000', '#ffffff80')).toBeNull();
  });
});

describe("a customer's override in TS", () => {
  test('a pale secondary text fails where it is drawn, in its theme only', () => {
    const failures = checkOverrides({ light: { 'muted-foreground': '#9aa39e' } });
    expect(where(failures)).toContain('light: muted-foreground on card');
    expect(failures.every((f) => f.mode === 'light' && f.fore === 'muted-foreground' && (f.ratio ?? 0) < 4.5)).toBe(true);
    expect(failures[0]?.message).toMatch(/^light: muted-foreground \(#9aa39e\) on \w[\w-]* \(#[0-9a-f]{6}\) is \d\.\d\d:1, needs 4\.5:1$/);
  });

  test('an alias follows its overridden target', () => {
    const failures = where(checkOverrides({ dark: { foreground: '#5c6661' } }));
    expect(failures).toContain('dark: card-foreground on card');
    expect(failures).toContain('dark: popover-foreground on popover');
  });

  test('a state ink too close to another state\'s ground fails at 3:1', () => {
    const failures = checkOverrides({ light: { 'bad-soft': '#3a3a3a' } });
    expect(failures.find((f) => f.fore === 'ok' && f.ground === 'bad-soft')).toMatchObject({ kind: 'ui', needs: 3 });
  });

  test('a value the check cannot read fails', () => {
    const [failure] = checkOverrides({ light: { primary: 'color-mix(in oklab, teal, black)' } });
    expect(failure).toMatchObject({ fore: 'primary', ratio: null });
    expect(failure?.message).toContain('is not a colour the check can read');
  });

  test('a good override passes', () => {
    expect(checkOverrides({ light: { primary: '#1f5a4e', accent: '#e3f0ea' }, dark: { primary: 'oklch(0.8 0.09 170)' } })).toEqual([]);
  });
});

describe("a customer's override in CSS", () => {
  const head = '@import "tailwindcss";\n@import "@loopfactory/tokens/tokens.css";\n';

  test('a pale primary fails in every light mode and names the mode', () => {
    const { failures, unchecked } = checkCss(`${head}:root { --primary: #6fb5a3; }`);
    expect(unchecked).toEqual([]);
    const modes = new Set(failures.map((f) => f.mode));
    expect([...modes].sort()).toEqual(['light on a dark device', 'light on a light device', 'system on a light device']);
    expect(where(failures)).toContain('system on a light device: primary on card');
  });

  test('a light override on :root alone leaks into the dark choice on a light device', () => {
    // `.dark` and `:root` weigh the same, so the later rule wins; the media query's
    // `:root:not(.light)` weighs more and keeps the system's dark intact.
    const { failures } = checkCss(`${head}:root { --primary: #1f5a4e; --ring: #1f5a4e; }`);
    expect(new Set(failures.map((f) => f.mode))).toEqual(new Set(['dark on a light device']));
  });

  test('the full override shape passes', () => {
    const css = `${head}
      :root { --primary: #1f5a4e; }
      @media (prefers-color-scheme: dark) { :root:not(.light) { --primary: #86cdb8; } }
      .dark { --primary: #86cdb8; }`;
    expect(checkCss(css)).toEqual({ failures: [], unchecked: [] });
  });

  test('follows var(), !important and @layer like the browser', () => {
    const brand = checkCss(`:root { --brand: #9ad0c0; --primary: var(--brand); }`).failures;
    expect(where(brand)).toContain('system on a light device: primary on card');
    // Layered rules lose to the unlayered tokens, unless important.
    expect(checkCss('@layer base { :root { --primary: #ffffff; } }').failures).toEqual([]);
    expect(checkCss('@layer base { :root { --primary: #ffffff !important; } }').failures.length).toBeGreaterThan(0);
    // html.dark weighs less than the media query's :root:not(.light); :root.dark the same, and comes later.
    expect(new Set(checkCss('html.dark { --foreground: #333333; }').failures.map((f) => f.mode))).toEqual(new Set(['dark on a light device']));
    expect(new Set(checkCss(':root.dark { --foreground: #333333; }').failures.map((f) => f.mode))).toEqual(
      new Set(['dark on a light device', 'dark on a dark device']),
    );
    expect(checkCss(':root { --primary: var(--primary); }').failures[0]?.ratio).toBeNull();
  });

  test('reports colour overrides it cannot place instead of passing them', () => {
    const { failures, unchecked } = checkCss(`${head}
      /* a comment with { braces } */
      .card { --primary: red; --gap: 4px; }
      @media (min-width: 40rem) { :root { --bad: red; } }
      :root { &.dark { --ok: red; } }
      @theme { --info: red; }
      @import "./brand.css";
      :root.acme { --primary: #9ad0c0; }
      html.acme { --primary: #9ad0c0; }
      @utility jump { color: var(--primary); &:hover { background: var(--accent); } }`);
    expect(failures).toEqual([]);
    expect(unchecked).toEqual([
      '.card { --primary: red }',
      '@media (min-width: 40rem) { --bad: red }',
      ':root { --ok: red }',
      '@theme { --info: red }',
      ':root.acme { --primary: #9ad0c0 }',
      'html.acme { --primary: #9ad0c0 }',
      '@import "./brand.css";',
    ]);
  });
});
