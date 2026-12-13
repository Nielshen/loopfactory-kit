import { colors, scale, shadows, THEMES, type ColorToken, type Theme } from './index.ts';

const HEADER = `/*
 * Loopfactory design tokens, colour direction "Loop-Teal".
 * Generated from packages/tokens/src/index.ts by \`bun run tokens:build\`: do not edit by hand.
 * Variable names follow shadcn/ui; --ok, --warn, --bad, --info and --agent are Loopfactory state tokens.
 * Light is the default. Dark applies with prefers-color-scheme: dark, or with class="dark".
 * class="light" on <html> forces light even when the system prefers dark.
 * System font stacks only: no web fonts, no external URLs.
 */
`;

function themed(theme: Theme, indent: string): string {
  const lines = [`${indent}color-scheme: ${theme};`];
  const all: [string, ColorToken][] = [...Object.entries(colors), ...Object.entries(shadows)];
  for (const [name, token] of all) {
    const value = token.alias === undefined ? token[theme] : `var(--${token.alias})`;
    lines.push(`${indent}--${name}: ${value};`);
  }
  return lines.join('\n');
}

/** The tokens as CSS custom properties: scale, light, dark by media query and by class. */
export function renderCss(): string {
  const scaleLines = Object.entries(scale).map(([name, t]) => `  --${name}: ${t.value};`);
  return [
    HEADER,
    `:root {\n${scaleLines.join('\n')}\n}\n`,
    `:root {\n${themed('light', '  ')}\n}\n`,
    `@media (prefers-color-scheme: dark) {\n  :root:not(.light) {\n${themed('dark', '    ')}\n  }\n}\n`,
    `.dark {\n${themed('dark', '  ')}\n}\n`,
  ].join('\n');
}

function themedJson(token: ColorToken): Record<Theme, string> {
  const out = { light: '', dark: '' };
  for (const theme of THEMES) out[theme] = token.alias === undefined ? token[theme] : `{${token.alias}}`;
  return out;
}

function scaleGroup(prefix: (name: string) => boolean): { name: string; value: string; usage: string }[] {
  return Object.entries(scale)
    .filter(([name]) => prefix(name))
    .map(([name, t]) => ({ name, value: t.value, usage: t.usage }));
}

/** The tokens as JSON, in the Loopfactory design-system format (aliases as `{name}`). */
export function renderJson(): string {
  const isRadius = (n: string) => n.startsWith('radius');
  const isSpace = (n: string) => n.startsWith('space-');
  const isType = (n: string) => n.startsWith('font-') || n.startsWith('text-');
  const doc = {
    name: 'Loopfactory Design System',
    direction: 'Loop-Teal',
    color: {
      themes: [
        { id: 'light', name: 'Light' },
        { id: 'dark', name: 'Dark' },
      ],
      tokens: Object.entries(colors).map(([name, t]) => ({ name, value: themedJson(t), usage: t.usage })),
    },
    type: { tokens: scaleGroup(isType) },
    spacing: { tokens: scaleGroup(isSpace) },
    radius: { tokens: scaleGroup(isRadius) },
    shadow: {
      tokens: Object.entries(shadows).map(([name, t]) => ({ name, value: themedJson(t), usage: t.usage })),
    },
    size: { tokens: scaleGroup((n) => !isRadius(n) && !isSpace(n) && !isType(n)) },
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}
