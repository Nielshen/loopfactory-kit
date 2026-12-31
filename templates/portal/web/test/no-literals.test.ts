/**
 * Every word a screen shows comes from the catalogue (plan 3.8): these
 * tests parse each component file and fail on a string literal in its
 * JSX, and they hold the catalogue to the protocol's error codes.
 *
 * A literal counts when it holds a letter and the user can see or hear
 * it: JSX text, the value of an attribute that is not on the list of
 * technical ones below, and a string or template that a child or such an
 * attribute renders directly, also through `?:`, `&&`, `||`, `??` and `+`.
 * A call ends the search: `t('states.retry')` is how a text gets in.
 *
 * Only JSX is checked. Texts that reach a screen from a `.ts` module
 * (`navigation.ts`, `lib/keys.ts`, `lib/roles.ts`, `lib/uploads.ts`,
 * `lib/draft.ts`) are not in the catalogue yet and pass unseen.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ERROR_CODES, ERROR_HTTP_STATUS } from '@loopfactory/console-protocol';
import { parseSync, Visitor } from 'vite';
import type { ApiErrorCode } from '@/api/errors';
import { t } from '@/text';
import { de } from '@/text/de';
import { t as lazyT } from '@/text/lazy';

const WEB = join(import.meta.dir, '..');
const LETTER = /\p{L}/u;

/**
 * Attributes whose value is never shown: styling, wiring, enums and SVG
 * geometry. Any other attribute with a letter in a literal value fails.
 * `aria-*` and `data-*` are technical except the ones in `ARIA_TEXT`.
 */
const TECHNICAL = new Set([
  'align',
  'autoCapitalize',
  'autoComplete',
  'autoCorrect',
  'className',
  'code',
  'dateTime',
  'fill',
  'health',
  'height',
  'href',
  'htmlFor',
  'icon',
  'id',
  'inputMode',
  'key',
  'kind',
  'name',
  'preserveAspectRatio',
  'rel',
  'role',
  'scope',
  'section',
  'state',
  'side',
  'size',
  'stroke',
  'strokeDasharray',
  'strokeLinecap',
  'strokeLinejoin',
  'strokeOpacity',
  'strokeWidth',
  'target',
  'tone',
  'type',
  'variant',
  'vectorEffect',
  'viewBox',
  'width',
  'x1',
  'x2',
  'y1',
  'y2',
]);
const ARIA_TEXT = new Set(['aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'aria-placeholder', 'aria-braillelabel']);

function technical(name: string): boolean {
  if (ARIA_TEXT.has(name)) return false;
  return TECHNICAL.has(name) || name.startsWith('aria-') || name.startsWith('data-');
}

// The parser's tree, as far as these tests walk it.
interface Node {
  type: string;
  start: number;
  [field: string]: unknown;
}

/** The string literals and templates with a letter that `expression` renders directly. */
function shown(expression: Node | null | undefined): Node[] {
  if (expression === null || expression === undefined) return [];
  switch (expression.type) {
    case 'Literal':
      return typeof expression.value === 'string' && LETTER.test(expression.value) ? [expression] : [];
    case 'TemplateLiteral': {
      const quasis = expression.quasis as { value: { cooked: string | null } }[];
      const own = quasis.some((q) => LETTER.test(q.value.cooked ?? '')) ? [expression] : [];
      return [...own, ...(expression.expressions as Node[]).flatMap(shown)];
    }
    case 'ConditionalExpression':
      return [...shown(expression.consequent as Node), ...shown(expression.alternate as Node)];
    case 'LogicalExpression':
      return [...shown(expression.left as Node), ...shown(expression.right as Node)];
    case 'BinaryExpression':
      return expression.operator === '+' ? [...shown(expression.left as Node), ...shown(expression.right as Node)] : [];
    case 'ParenthesizedExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
      return shown(expression.expression as Node);
    default:
      return [];
  }
}

/** `line: text` for every literal `source`'s JSX shows. */
export function literals(source: string, file = 'screen.tsx'): string[] {
  const parsed = parseSync(file, source, { lang: 'tsx' });
  if (parsed.errors.length > 0) throw new Error(`${file}: ${parsed.errors.map((e) => e.message).join('; ')}`);
  const found: Node[] = [];
  new Visitor({
    JSXText(node) {
      if (LETTER.test(node.value)) found.push(node as unknown as Node);
    },
    JSXAttribute(node) {
      const name = node.name.type === 'JSXIdentifier' ? node.name.name : `${node.name.namespace.name}:${node.name.name.name}`;
      if (technical(name) || node.value === null) return;
      if (node.value.type === 'Literal') {
        if (typeof node.value.value === 'string' && LETTER.test(node.value.value)) found.push(node.value as unknown as Node);
      } else if (node.value.type === 'JSXExpressionContainer') {
        found.push(...shown(node.value.expression as unknown as Node));
      }
    },
    JSXElement(node) {
      for (const child of node.children) {
        if (child.type === 'JSXExpressionContainer') found.push(...shown(child.expression as unknown as Node));
      }
    },
    JSXFragment(node) {
      for (const child of node.children) {
        if (child.type === 'JSXExpressionContainer') found.push(...shown(child.expression as unknown as Node));
      }
    },
  }).visit(parsed.program);
  const line = (at: number) => source.slice(0, at).split('\n').length;
  return found
    .sort((a, b) => a.start - b.start)
    .map((node) => `${line(node.start)}: ${source.slice(node.start, (node.end as number) ?? node.start).trim().slice(0, 80)}`);
}

/** The files below `dir` whose name ends in `suffix`, tests left out. */
function sources(dir: string, suffix: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path, suffix);
    return suffix.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function components(dir: string): string[] {
  return sources(dir, /\.tsx$/);
}

/**
 * The modules only a lazy chunk loads (`import()` in `console.tsx`,
 * `project.tsx` and `shortcuts.tsx`): the only ones that may read the lazy
 * catalogue, which would otherwise join the first page.
 */
const LAZY = [
  'src/components/palette.tsx',
  'src/components/panel.tsx',
  'src/components/shortcut-help.tsx',
  'src/screens/admin/secret-list.tsx',
  'src/screens/admin/secrets.tsx',
  'src/screens/files/files.tsx',
  'src/screens/projects/monitoring.tsx',
];

describe('no literal in a screen', () => {
  test('no component file shows a string literal', () => {
    const found = components(join(WEB, 'src')).flatMap((path) =>
      literals(readFileSync(path, 'utf8'), path).map((hit) => `${relative(WEB, path)}:${hit}`),
    );
    expect(found).toEqual([]);
  });

  test('a literal in JSX text, a shown attribute or a rendered expression fails', () => {
    for (const screen of [
      'const A = () => <p>Hallo</p>;',
      'const A = () => <button aria-label="Schließen" />;',
      'const A = () => <input placeholder={"Suchen"} />;',
      'const A = () => <Empty title="Noch keine App" />;',
      'const A = ({ n }) => <p>{n === 1 ? "eine" : `${n} Dateien`}</p>;',
      'const A = ({ x }) => <p>{x ?? "keine"}</p>;',
      'const A = ({ x }) => <p>{"Stand " + x}</p>;',
      'const A = ({ ok }) => <a title={ok ? undefined : "Gesperrt"} />;',
      'const A = () => <><span>{"Text"}</span></>;',
    ]) {
      expect({ screen, found: literals(screen).length > 0 }).toEqual({ screen, found: true });
    }
  });

  test('catalogue texts, technical attributes and signs pass', () => {
    for (const screen of [
      "const A = () => <p className=\"m-0 flex\">{t('states.retry')}</p>;",
      "const A = () => <Icon name=\"search\" aria-hidden=\"true\" />;",
      "const A = ({ x }) => <Badge tone=\"ok\" variant={x ? 'default' : 'secondary'}>{x}</Badge>;",
      'const A = ({ id }) => <li id={`project-${id}`} data-state="open">{"·"} → ↗ {`# ${id}`}</li>;',
      "const A = ({ s }) => <p aria-current={s ? 'page' : undefined}>{label(s, 'Fallback')}</p>;",
    ]) {
      expect({ screen, found: literals(screen) }).toEqual({ screen, found: [] });
    }
  });
});

describe('t', () => {
  test('fills a text in and reads a plain one', () => {
    expect(t('states.retry')).toBe('Erneut versuchen');
    expect(t('states.loading', 'Der Verlauf')).toBe('Der Verlauf lädt …');
    expect(t('chat.channel.fresh', 3)).toBe('3 neue Nachrichten ↓');
    expect(t(`errors.${'not-found' as ApiErrorCode}`)).toBe(de.errors['not-found']);
  });

  test('keys and their values are checked by the compiler', () => {
    // @ts-expect-error: no such text.
    void (() => t('states.nope'));
    // @ts-expect-error: `states.loading` takes what is loading.
    void (() => t('states.loading'));
    // @ts-expect-error: `states.retry` takes nothing.
    void (() => t('states.retry', 'x'));
    // @ts-expect-error: a section is not a text.
    void (() => t('states'));
  });

  test('a lazy chunk reads both catalogues; the first page only its own', () => {
    expect(lazyT('files.count', 1, false)).toBe('1 Datei');
    expect(lazyT('states.retry')).toBe(t('states.retry'));
    // @ts-expect-error: the lazy texts are not in the first page's catalogue.
    void (() => t('files.upload'));
  });

  test('only the lazy chunks import the lazy catalogue', () => {
    const importers = sources(join(WEB, 'src'), /\.tsx?$/)
      .filter((path) => /from '(?:@\/text\/lazy|\.\/lazy|@\/text\/de-lazy|\.\/de-lazy)'/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(WEB, path))
      .sort();
    expect(importers).toEqual([...LAZY, 'src/text/lazy.ts'].sort());
  });
});

describe('the error catalogue', () => {
  // The client's own codes on top of the protocol's (`api/errors.ts`).
  const CLIENT: readonly ApiErrorCode[] = ['network', 'malformed', 'aborted'];

  test('every error code of the protocol and the client has a sentence', () => {
    const codes = new Set<string>([...ERROR_CODES, ...Object.keys(ERROR_HTTP_STATUS), ...CLIENT]);
    const sentences: Record<string, string> = de.errors;
    const missing = [...codes].filter((code) => (sentences[code] ?? '').trim() === '');
    expect(missing).toEqual([]);
    expect(Object.keys(sentences).sort()).toEqual([...codes].sort());
  });
});
