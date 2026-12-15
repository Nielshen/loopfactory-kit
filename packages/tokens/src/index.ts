/**
 * Loopfactory design tokens, colour direction "Loop-Teal".
 *
 * Colour names follow shadcn/ui; ok, warn, bad, info and agent are the
 * Loopfactory state tokens. This module is the source: `tokens.css` and
 * `tokens.json` are rendered from it (`bun run tokens:build`), and a test
 * keeps them in sync.
 */

export type Theme = 'light' | 'dark';

export const THEMES: readonly Theme[] = ['light', 'dark'];

/** A colour with one value per theme, or an alias of another colour. */
export interface ColorToken {
  readonly light: string;
  readonly dark: string;
  /** When set, the CSS writes `var(--<alias>)` and the values equal the alias's. */
  readonly alias?: string;
  readonly usage: string;
}

function color(light: string, dark: string, usage: string): ColorToken {
  return { light, dark, usage };
}

export const colors = {
  background: color('#f3f5f2', '#101513', 'Page ground behind cards; header and footer sit on card.'),
  foreground: color('#17201d', '#e7ede9', 'Body text and headings on background, card and muted.'),
  card: color('#ffffff', '#19201d', 'Cards, status tiles, inbox lists, site header and footer.'),
  'card-foreground': { light: '#17201d', dark: '#e7ede9', alias: 'foreground', usage: 'Text on card.' },
  popover: { light: '#ffffff', dark: '#19201d', alias: 'card', usage: 'Menus and tooltips, such as the version picker; same as card.' },
  'popover-foreground': { light: '#17201d', dark: '#e7ede9', alias: 'foreground', usage: 'Text on popover.' },
  primary: color('#2c6e5f', '#7cc4ae', 'Brand teal: the one main button per view, links, unread dot, active tab underline.'),
  'primary-foreground': color('#ffffff', '#0c1a15', 'Text and icons on a primary fill. Never literal white in dark.'),
  secondary: { light: '#e9eeea', dark: '#232c28', alias: 'muted', usage: 'Secondary buttons: a muted fill, no border.' },
  'secondary-foreground': { light: '#17201d', dark: '#e7ede9', alias: 'foreground', usage: 'Text on secondary.' },
  muted: color('#e9eeea', '#232c28', 'Soft surfaces: inputs, code blocks, human badge, neutral chips, row dividers inside cards.'),
  'muted-foreground': color('#56625c', '#9daaa3', 'Secondary text (times, captions, inactive tabs) on background, card and muted.'),
  accent: color('#dcebe5', '#1d3832', 'Active navigation pill, selection, the agent badge fill.'),
  'accent-foreground': color('#2c6e5f', '#7cc4ae', 'Text and icons on accent.'),
  destructive: color('#b3261e', '#f2928a', 'Destructive actions and hard-to-undo reviews; same hue as bad.'),
  'destructive-foreground': color('#ffffff', '#2a0e0c', 'Text on a destructive fill.'),
  border: color('#dde4df', '#2c3631', 'Hairline under headers and tab rows. Decorative only: controls are told apart by fill.'),
  input: { light: '#dde4df', dark: '#2c3631', alias: 'border', usage: 'shadcn slot for input outlines; inputs are filled with muted.' },
  ring: color('#2c6e5f', '#7cc4ae', 'Focus ring (2px solid, 2px offset) and the selected-card ring.'),
  ok: color('#2b7348', '#7fcf9b', 'Healthy, green CI, done. Always with an icon or word.'),
  'ok-soft': color('#e0f0e5', '#1b3325', 'Ground of an ok badge and the halo of a healthy status dot.'),
  warn: color('#8f5500', '#f0b567', 'Degraded, waiting on you, late.'),
  'warn-soft': color('#fbeacf', '#3a2b15', 'Ground of a warn badge.'),
  bad: color('#b3261e', '#f2928a', 'Down, failed, conflict. Never told from ok by hue alone.'),
  'bad-soft': color('#fbe1de', '#3c1f1d', 'Ground of a bad badge.'),
  info: color('#2f5f86', '#8db8dd', 'Neutral notices: changed, another version, digest.'),
  'info-soft': color('#e1ebf4', '#1a2833', 'Ground of an info badge.'),
  agent: { light: '#2c6e5f', dark: '#7cc4ae', alias: 'primary', usage: 'Agent ink: agent badge text, agent avatar ink, live pulse.' },
  'agent-soft': { light: '#dcebe5', dark: '#1d3832', alias: 'accent', usage: 'Agent badge and agent avatar fill.' },
  'agent-tint': color('#f5faf7', '#16221e', 'Ground of a card written by an agent.'),
  'agent-ring': color('#2c6e5f33', '#7cc4ae40', '1px inset outline of an agent card (decorative; the badge carries the meaning).'),
} as const satisfies Record<string, ColorToken>;

export type ColorName = keyof typeof colors;

/** A colour's value in a theme, with aliases resolved. */
export function colorValue(name: ColorName, theme: Theme): string {
  return colors[name][theme];
}

/** Themed values that are not colours. */
export const shadows = {
  'shadow-card': {
    light: '0 1px 2px rgba(23, 32, 29, 0.04), 0 6px 20px rgba(23, 32, 29, 0.05)',
    dark: 'none',
    usage: 'Every card and tile; dark relies on surface steps instead.',
  },
  'shadow-popover': {
    light: '0 12px 32px rgba(23, 32, 29, 0.14)',
    dark: '0 12px 32px rgba(0, 0, 0, 0.5)',
    usage: 'Menus and popovers that float above the page, such as the account menu and the version picker.',
  },
  'shadow-selected': {
    light: '0 0 0 2px #2c6e5f',
    dark: '0 0 0 2px #7cc4ae',
    usage: 'Selected card, picked variant.',
  },
} as const satisfies Record<string, ColorToken>;

export interface ScaleToken {
  readonly value: string;
  readonly usage: string;
}

/** Theme-independent tokens, in the order the CSS writes them. */
export const scale = {
  radius: { value: '10px', usage: 'shadcn base radius: buttons, inputs, code blocks.' },
  'radius-card': { value: '18px', usage: 'Cards, status tiles, inbox lists.' },
  'radius-chip': { value: '6px', usage: 'App monogram, kbd, small inline code.' },
  'radius-pill': { value: '999px', usage: 'Badges, nav links, filter chips, status dots.' },
  'space-1': { value: '4px', usage: 'Gap inside a badge.' },
  'space-2': { value: '8px', usage: 'Gap between chips and buttons in a row.' },
  'space-3': { value: '12px', usage: 'Gap between stacked cards; button side padding.' },
  'space-4': { value: '16px', usage: 'Card padding (compact), grid gap.' },
  'space-5': { value: '20px', usage: 'Reading-pane padding; column gap.' },
  'space-6': { value: '24px', usage: 'Page side padding; header padding.' },
  'space-7': { value: '28px', usage: 'Gap between page sections.' },
  'space-12': { value: '48px', usage: 'Section spacing on landing pages.' },
  'target-min': { value: '44px', usage: 'Minimum height of anything clickable on touch surfaces.' },
  'control-h': { value: '40px', usage: 'Button and input height in the console.' },
  'border-w': { value: '1px', usage: 'Hairline width.' },
  'font-sans': {
    value: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    usage: 'Everything but code. System fonts only.',
  },
  'font-mono': {
    value: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
    usage: 'Paths, SHAs, diffs, logs.',
  },
  'font-heading': { value: 'var(--font-sans)', usage: 'Headings.' },
  'font-weight-heading': { value: '650', usage: 'Headings, card titles, labels.' },
  'text-xs': { value: '13px', usage: 'Caption, badges.' },
  'text-sm': { value: '14px', usage: 'Labels, buttons, nav.' },
  'text-base': { value: '15px', usage: 'Body.' },
  'text-lg': { value: '17px', usage: 'Card titles, lead.' },
  'text-xl': { value: '19px', usage: 'Small headings.' },
  'text-2xl': { value: '22px', usage: 'Section headings.' },
  'text-3xl': { value: '36px', usage: 'Page titles.' },
  'text-4xl': { value: '40px', usage: 'Hero.' },
} as const satisfies Record<string, ScaleToken>;

export type ScaleName = keyof typeof scale;
