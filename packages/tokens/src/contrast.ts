/**
 * Contrast checks for the tokens and for a customer's overrides of them.
 *
 * Every text and state pair the console draws is held to WCAG 2: 4.5:1 for
 * text (1.4.3), 3:1 for UI parts such as the focus ring and status dots
 * (1.4.11). Large text would need only 3:1, but every text token is also
 * used at body size, so text pairs are held to 4.5:1.
 *
 * A customer restyles by overriding the variables in its own CSS.
 * `checkCss` reads that CSS the way a browser applies it to `<html>`, in
 * every theme choice on a light and a dark device, so an override that
 * breaks contrast fails the customer's `check`.
 */
import { colors, THEMES, type ColorName, type Theme } from './index.ts';
import { renderCss } from './render.ts';

/** What a pair is held to. */
export type PairKind = 'text' | 'ui';

export const MINIMUM: Readonly<Record<PairKind, number>> = { text: 4.5, ui: 3 };

export interface ContrastPair {
  readonly fore: ColorName;
  readonly ground: ColorName;
  readonly kind: PairKind;
}

const SOFT = ['ok-soft', 'warn-soft', 'bad-soft', 'info-soft'] as const;
const STATES = ['ok', 'warn', 'bad', 'info'] as const;
const SURFACES = ['background', 'card', 'popover', 'muted', 'secondary', 'accent', 'agent-tint'] as const;

/** Colours that carry no meaning of their own, so no pair holds them. */
export const DECORATIVE: readonly ColorName[] = ['border', 'input', 'agent-ring'];

function pairs(fore: ColorName, grounds: readonly ColorName[], kind: PairKind): ContrastPair[] {
  return grounds.map((ground) => ({ fore, ground, kind }));
}

/** Each colour on the grounds the console draws it on. */
export const PAIRS: readonly ContrastPair[] = [
  // Body text, secondary text and links on every surface and in alert panels.
  ...pairs('foreground', [...SURFACES, 'agent-soft', ...SOFT], 'text'),
  ...pairs('muted-foreground', [...SURFACES, ...SOFT], 'text'),
  ...pairs('primary', [...SURFACES, ...SOFT], 'text'),
  // The shadcn foreground of each fill.
  ...pairs('card-foreground', ['card'], 'text'),
  ...pairs('popover-foreground', ['popover'], 'text'),
  ...pairs('secondary-foreground', ['secondary'], 'text'),
  ...pairs('accent-foreground', ['accent'], 'text'),
  ...pairs('primary-foreground', ['primary'], 'text'),
  ...pairs('destructive-foreground', ['destructive'], 'text'),
  ...pairs('destructive', ['background', 'card', 'popover'], 'text'),
  // Inverted chips: a foreground fill with card or background text.
  ...pairs('card', ['foreground'], 'text'),
  ...pairs('background', ['foreground'], 'text'),
  // A state's word on its badge and on plain surfaces; its dot in another state's panel.
  ...STATES.flatMap((state) => [
    ...pairs(state, [`${state}-soft`, 'background', 'card'], 'text'),
    ...pairs(state, SOFT.filter((soft) => soft !== `${state}-soft`), 'ui'),
  ]),
  ...pairs('agent', ['agent-soft', 'agent-tint', 'background', 'card'], 'text'),
  // The focus ring wherever focus can land.
  ...pairs('ring', [...SURFACES, 'agent-soft', ...SOFT], 'ui'),
];

/** One pair below its minimum, or a colour the check cannot read. */
export interface ContrastFailure {
  /** The theme, or the theme choice and the device's preference for CSS. */
  readonly mode: string;
  readonly fore: ColorName;
  readonly ground: ColorName;
  readonly kind: PairKind;
  /** Null when a value is not a colour the check can read. */
  readonly ratio: number | null;
  readonly needs: number;
  readonly message: string;
}

/** A colour as sRGB channels and alpha, each 0 to 1. */
interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));

const encode = (x: number) => clamp(x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** OKLab to sRGB; out-of-gamut channels are clipped. */
function fromOklab(l: number, a: number, b: number, alpha: number): Rgba {
  const l3 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m3 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s3 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return {
    r: encode(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3),
    g: encode(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3),
    b: encode(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3),
    a: alpha,
  };
}

function fromHsl(h: number, s: number, l: number, alpha: number): Rgba {
  const k = (n: number) => (n + h / 30) % 12;
  const chroma = s * Math.min(l, 1 - l);
  const f = (n: number) => l - chroma * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return { r: f(0), g: f(8), b: f(4), a: alpha };
}

/** A number, a percentage of `full`, or an angle in degrees; `none` is 0. */
function component(text: string, full: number): number | null {
  if (text === 'none') return 0;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|deg|rad|grad|turn)?$/.exec(text);
  if (match === null) return null;
  const n = Number(match[1]);
  switch (match[2]) {
    case '%':
      return (n / 100) * full;
    case 'rad':
      return (n * 180) / Math.PI;
    case 'grad':
      return n * 0.9;
    case 'turn':
      return n * 360;
    default:
      return n;
  }
}

function hex(value: string): Rgba | null {
  if (!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(value)) return null;
  const digits = value.length <= 5 ? value.slice(1).split('').map((d) => d + d) : value.slice(1).match(/../g) ?? [];
  const [r = 0, g = 0, b = 0, a = 255] = digits.map((d) => Number.parseInt(d, 16));
  return { r: r / 255, g: g / 255, b: b / 255, a: a / 255 };
}

/**
 * Reads a CSS colour: hex, rgb(), hsl(), oklab(), oklch(), white, black or
 * transparent. Anything else (named colours, color-mix(), light-dark(),
 * relative colours) is null, which the checks report rather than pass.
 */
export function parseColor(input: string): Rgba | null {
  const value = input.trim().toLowerCase();
  if (value === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (value === 'white') return { r: 1, g: 1, b: 1, a: 1 };
  if (value === 'black') return { r: 0, g: 0, b: 0, a: 1 };
  if (value.startsWith('#')) return hex(value);
  const call = /^(rgba?|hsla?|oklab|oklch)\(([^()]*)\)$/.exec(value);
  if (call === null) return null;
  const [, fn = '', inner = ''] = call;
  const [main = '', slash, ...rest] = inner.split('/');
  if (rest.length > 0) return null;
  const parts = main.trim().split(/\s*,\s*|\s+/).filter((p) => p !== '');
  const alphaText = slash?.trim() ?? (parts.length === 4 ? parts.pop() : undefined);
  if (parts.length !== 3) return null;
  const alpha = alphaText === undefined ? 1 : component(alphaText, 1);
  const [x, y, z] = parts as [string, string, string];
  if (alpha === null) return null;
  if (fn.startsWith('rgb')) {
    const [r, g, b] = [component(x, 255), component(y, 255), component(z, 255)];
    if (r === null || g === null || b === null) return null;
    return { r: clamp(r / 255), g: clamp(g / 255), b: clamp(b / 255), a: clamp(alpha) };
  }
  if (fn.startsWith('hsl')) {
    const [h, s, l] = [component(x, 360), component(y, 100), component(z, 100)];
    if (h === null || s === null || l === null) return null;
    return fromHsl(((h % 360) + 360) % 360, clamp(s / 100), clamp(l / 100), clamp(alpha));
  }
  const l = component(x, 1);
  if (fn === 'oklab') {
    const [a, b] = [component(y, 0.4), component(z, 0.4)];
    if (l === null || a === null || b === null) return null;
    return fromOklab(l, a, b, clamp(alpha));
  }
  const [c, h] = [component(y, 0.4), component(z, 360)];
  if (l === null || c === null || h === null) return null;
  const rad = (h * Math.PI) / 180;
  return fromOklab(l, c * Math.cos(rad), c * Math.sin(rad), clamp(alpha));
}

/** `top` drawn over an opaque `under`, blended in sRGB as browsers do. */
function over(top: Rgba, under: Rgba): Rgba {
  const mix = (t: number, u: number) => t * top.a + u * (1 - top.a);
  return { r: mix(top.r, under.r), g: mix(top.g, under.g), b: mix(top.b, under.b), a: 1 };
}

const luminance = (c: Rgba) => 0.2126 * decode(c.r) + 0.7152 * decode(c.g) + 0.0722 * decode(c.b);

function ratio(fore: Rgba, ground: Rgba): number {
  const [hi, lo] = [luminance(over(fore, ground)), luminance(ground)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The WCAG 2 contrast ratio of two CSS colours, or null when either is
 * unreadable. A translucent `fore` is drawn over `ground`; `ground` must be
 * opaque.
 */
export function contrastRatio(fore: string, ground: string): number | null {
  const [f, g] = [parseColor(fore), parseColor(ground)];
  return f === null || g === null || g.a < 1 ? null : ratio(f, g);
}

/** Every pair below its minimum in one resolved set of colours. */
export function checkPalette(palette: Readonly<Record<ColorName, string | null>>, mode: string): ContrastFailure[] {
  const page = parseColor(palette.background ?? '');
  const failures: ContrastFailure[] = [];
  for (const { fore, ground, kind } of PAIRS) {
    const needs = MINIMUM[kind];
    const [f, g] = [parseColor(palette[fore] ?? ''), parseColor(palette[ground] ?? '')];
    // A translucent ground shows the page behind it.
    const base = g === null || g.a === 1 ? g : page === null || page.a < 1 ? null : over(g, page);
    const value = f === null || base === null ? null : ratio(f, base);
    if (value !== null && value >= needs) continue;
    const shown = (name: ColorName) => palette[name] ?? 'unset';
    const message =
      value === null
        ? `${mode}: ${fore} (${shown(fore)}) on ${ground} (${shown(ground)}) is not a colour the check can read`
        : `${mode}: ${fore} (${shown(fore)}) on ${ground} (${shown(ground)}) is ${value.toFixed(2)}:1, needs ${needs}:1`;
    failures.push({ mode, fore, ground, kind, ratio: value, needs, message });
  }
  return failures;
}

/** The value after `var()` references are replaced, or null when one is unset or a cycle. */
function resolveVars(value: string, vars: ReadonlyMap<string, string>, depth = 0): string | null {
  const start = value.indexOf('var(');
  if (start < 0) return value.trim();
  if (depth > 32) return null;
  let level = 0;
  let comma = -1;
  let end = -1;
  for (let i = start + 4; i < value.length && end < 0; i += 1) {
    const ch = value[i];
    if (ch === '(') level += 1;
    else if (ch === ')') {
      if (level === 0) end = i;
      else level -= 1;
    } else if (ch === ',' && level === 0 && comma < 0) comma = i;
  }
  if (end < 0) return null;
  const name = value.slice(start + 4, comma < 0 ? end : comma).trim();
  const named = vars.get(name);
  const fallback = comma < 0 ? undefined : value.slice(comma + 1, end);
  const raw = named ?? fallback;
  if (raw === undefined) return null;
  const inner = resolveVars(raw, vars, depth + 1);
  if (inner === null) return null;
  return resolveVars(value.slice(0, start) + inner + value.slice(end + 1), vars, depth + 1);
}

function palette(vars: ReadonlyMap<string, string>): Record<ColorName, string | null> {
  const out = {} as Record<ColorName, string | null>;
  for (const name of Object.keys(colors) as ColorName[]) {
    const raw = vars.get(`--${name}`);
    out[name] = raw === undefined ? null : resolveVars(raw, vars);
  }
  return out;
}

export type Overrides = Partial<Record<Theme, Partial<Record<ColorName, string>>>>;

/**
 * Checks the tokens with values replaced per theme, as a customer's TS
 * override would. A value may be any colour `parseColor` reads, or
 * `var(--name)` of another colour; an alias follows its target unless it is
 * replaced too.
 */
export function checkOverrides(overrides: Overrides = {}): ContrastFailure[] {
  return THEMES.flatMap((theme) => {
    const vars = new Map<string, string>();
    for (const [name, token] of Object.entries(colors)) {
      vars.set(`--${name}`, 'alias' in token ? `var(--${token.alias})` : token[theme]);
    }
    for (const [name, value] of Object.entries(overrides[theme] ?? {})) vars.set(`--${name}`, value);
    return checkPalette(palette(vars), theme);
  });
}

// --- Reading CSS ---

type Node = { kind: 'decl'; name: string; value: string } | { kind: 'block'; prelude: string; children: Node[] };

/** A small CSS reader: blocks and declarations, comments and strings skipped. */
function parseCss(css: string): Node[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  let i = 0;
  const block = (): Node[] => {
    const nodes: Node[] = [];
    let buf = '';
    const flush = () => {
      const text = buf.trim();
      buf = '';
      const colon = text.indexOf(':');
      if (text === '' || text.startsWith('@') || colon < 0) return;
      nodes.push({ kind: 'decl', name: text.slice(0, colon).trim(), value: text.slice(colon + 1).trim() });
    };
    while (i < src.length) {
      const ch = src[i] ?? '';
      i += 1;
      if (ch === '"' || ch === "'") {
        const close = src.indexOf(ch, i);
        const stop = close < 0 ? src.length : close + 1;
        buf += ch + src.slice(i, stop);
        i = stop;
      } else if (ch === '{') {
        const prelude = buf.trim();
        buf = '';
        nodes.push({ kind: 'block', prelude, children: block() });
      } else if (ch === ';') flush();
      else if (ch === '}') {
        flush();
        return nodes;
      } else buf += ch;
    }
    flush();
    return nodes;
  };
  return block();
}

/** Splits on commas outside parentheses. */
function splitTop(text: string): string[] {
  const out: string[] = [];
  let level = 0;
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(') level += 1;
    else if (text[i] === ')') level -= 1;
    else if (text[i] === ',' && level === 0) {
      out.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  out.push(text.slice(from).trim());
  return out;
}

/** A selector that can only match `<html>`: `html`, `:root`, `.x` and `:not(.x)` compounded. */
interface RootSelector {
  readonly has: readonly string[];
  readonly lacks: readonly string[];
  readonly specificity: number;
}

const THEME_CLASSES: readonly string[] = THEMES;

function rootSelector(selector: string): RootSelector | null {
  const has: string[] = [];
  const lacks: string[] = [];
  let specificity = 0;
  let root = false;
  let rest = selector.trim();
  if (rest.startsWith('html')) {
    rest = rest.slice(4);
    specificity += 1;
    root = true;
  }
  while (rest !== '') {
    const m = /^(?::root|\.([\w-]+)|:not\(\s*\.([\w-]+)\s*\))/.exec(rest);
    if (m === null) return null;
    if (m[1] !== undefined) has.push(m[1]);
    else if (m[2] !== undefined) lacks.push(m[2]);
    else root = true;
    specificity += 100;
    rest = rest.slice(m[0].length);
  }
  // Only the theme classes are known to sit on <html>; a rule needing another
  // class (a brand class, or a bare class on any element) is not followed.
  if (!has.every((c) => THEME_CLASSES.includes(c))) return null;
  return root || has.length > 0 ? { has, lacks, specificity } : null;
}

interface Declaration {
  readonly selector: RootSelector;
  readonly device: Theme | null;
  /** Normal layered 0, normal 1, !important 2, !important layered 3. */
  readonly tier: number;
  readonly order: number;
  readonly name: string;
  readonly value: string;
}

const COLOR_PROPS = new Set(Object.keys(colors).map((name) => `--${name}`));

interface Context {
  readonly device: Theme | null;
  readonly layered: boolean;
  /** Where the check cannot tell whether a rule applies. */
  readonly opaque: string | null;
}

function collect(nodes: Node[], ctx: Context, out: Declaration[], unchecked: string[]): void {
  for (const node of nodes) {
    if (node.kind !== 'block') {
      // A declaration outside a style rule, such as in Tailwind's @theme.
      if (COLOR_PROPS.has(node.name)) unchecked.push(`${ctx.opaque ?? 'top level'} { ${node.name}: ${node.value} }`);
      continue;
    }
    const prelude = node.prelude.replace(/\s+/g, ' ');
    if (prelude.startsWith('@')) {
      const media = /^@media \(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)$/i.exec(prelude);
      if (media !== null && ctx.device === null) collect(node.children, { ...ctx, device: media[1]?.toLowerCase() as Theme }, out, unchecked);
      else if (/^@layer\b/i.test(prelude)) collect(node.children, { ...ctx, layered: true }, out, unchecked);
      else collect(node.children, { ...ctx, opaque: ctx.opaque ?? prelude }, out, unchecked);
      continue;
    }
    const selectors = splitTop(prelude).map((text) => ({ text, root: ctx.opaque === null ? rootSelector(text) : null }));
    for (const child of node.children) {
      if (child.kind === 'block') {
        // Nested rules: the check does not follow CSS nesting.
        collect([child], { ...ctx, opaque: ctx.opaque ?? prelude }, out, unchecked);
        continue;
      }
      if (!child.name.startsWith('--')) continue;
      const important = /!\s*important$/i.test(child.value);
      const value = child.value.replace(/!\s*important$/i, '').trim();
      const tier = important ? (ctx.layered ? 3 : 2) : ctx.layered ? 0 : 1;
      for (const { text, root } of selectors) {
        if (root !== null) out.push({ selector: root, device: ctx.device, tier, order: out.length, name: child.name, value });
        else if (COLOR_PROPS.has(child.name)) unchecked.push(`${ctx.opaque ?? text} { ${child.name}: ${child.value} }`);
      }
    }
  }
}

/** The theme choices of `src/lib/theme.ts` (none, `light`, `dark` on `<html>`) on either device. */
const MODES: readonly { readonly id: string; readonly classes: readonly string[]; readonly device: Theme }[] = [
  { id: 'system on a light device', classes: [], device: 'light' },
  { id: 'system on a dark device', classes: [], device: 'dark' },
  { id: 'light on a light device', classes: ['light'], device: 'light' },
  { id: 'light on a dark device', classes: ['light'], device: 'dark' },
  { id: 'dark on a light device', classes: ['dark'], device: 'light' },
  { id: 'dark on a dark device', classes: ['dark'], device: 'dark' },
];

/** The custom properties `<html>` ends up with: the cascade's winner for each name. */
function cascade(declarations: readonly Declaration[], classes: readonly string[], device: Theme): Map<string, string> {
  const winners = new Map<string, Declaration>();
  const beats = (a: Declaration, b: Declaration) =>
    a.tier !== b.tier ? a.tier > b.tier : a.selector.specificity !== b.selector.specificity ? a.selector.specificity > b.selector.specificity : a.order > b.order;
  for (const d of declarations) {
    if (d.device !== null && d.device !== device) continue;
    if (!d.selector.has.every((c) => classes.includes(c)) || d.selector.lacks.some((c) => classes.includes(c))) continue;
    const current = winners.get(d.name);
    if (current === undefined || beats(d, current)) winners.set(d.name, d);
  }
  return new Map([...winners].map(([name, d]) => [name, d.value]));
}

export interface CssCheck {
  readonly failures: ContrastFailure[];
  /** Colour overrides the check cannot place: scoped selectors, other media queries, nesting. */
  readonly unchecked: string[];
}

/**
 * Checks a customer's CSS as it lands on top of `tokens.css`: every theme
 * choice on a light and on a dark device, so a light override that leaks
 * into a forced dark theme is caught too. Pass the file that imports the
 * tokens; rules on `html`, `:root`, `.light`, `.dark`, inside
 * `@media (prefers-color-scheme: …)` and inside `@layer` are followed.
 */
export function checkCss(css: string): CssCheck {
  const declarations: Declaration[] = [];
  const unchecked: string[] = [];
  const top: Context = { device: null, layered: false, opaque: null };
  collect(parseCss(renderCss()), top, declarations, []);
  collect(parseCss(css), top, declarations, unchecked);
  // An imported stylesheet of the customer's own is not read.
  for (const [rule, url = ''] of css.replace(/\/\*[\s\S]*?\*\//g, ' ').matchAll(/@import\s+(?:url\()?\s*["']([^"']+)["'][^;]*;/g)) {
    if (url !== 'tailwindcss' && !url.startsWith('@loopfactory/tokens')) unchecked.push(rule.trim());
  }
  const failures = MODES.flatMap((mode) => checkPalette(palette(cascade(declarations, mode.classes, mode.device)), mode.id));
  return { failures, unchecked };
}
