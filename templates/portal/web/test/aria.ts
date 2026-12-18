/**
 * An ARIA snapshot in the shape of Playwright's: one line per landmark,
 * heading, list and control, with its accessible name and state, indented
 * by nesting. Small on purpose: it knows the roles the shell uses and
 * names elements from `aria-labelledby`, `aria-label` or their text. A
 * subtree can be left out (`skip`), so the shell's snapshot does not
 * change with every screen.
 */

const IMPLICIT: Record<string, string> = {
  NAV: 'navigation',
  MAIN: 'main',
  A: 'link',
  BUTTON: 'button',
  UL: 'list',
  OL: 'list',
  LI: 'listitem',
  DIALOG: 'dialog',
  H1: 'heading',
  H2: 'heading',
  H3: 'heading',
  H4: 'heading',
  H5: 'heading',
  H6: 'heading',
  SELECT: 'combobox',
  TEXTAREA: 'textbox',
  FIGURE: 'figure',
  TABLE: 'table',
};

/** Roles that are shown with a name taken from their text. */
const NAMED_BY_TEXT = new Set(['link', 'button', 'heading', 'option', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'tab']);
/** Roles worth a line; others only pass their children through. */
const SHOWN = new Set([...NAMED_BY_TEXT, 'navigation', 'main', 'region', 'list', 'listitem', 'dialog', 'textbox', 'combobox', 'listbox', 'group', 'menu', 'status', 'checkbox', 'searchbox', 'figure', 'table']);

function role(element: Element): string | undefined {
  const explicit = element.getAttribute('role');
  if (explicit !== null) return explicit.split(/\s+/)[0];
  if (element.tagName === 'A') return element.hasAttribute('href') ? 'link' : undefined;
  if (element.tagName === 'INPUT') {
    const type = (element as HTMLInputElement).type;
    if (type === 'checkbox') return 'checkbox';
    if (type === 'search') return 'searchbox';
    return ['button', 'submit', 'reset'].includes(type) ? 'button' : 'textbox';
  }
  if (element.tagName === 'SECTION') return element.hasAttribute('aria-label') || element.hasAttribute('aria-labelledby') ? 'region' : undefined;
  return IMPLICIT[element.tagName];
}

function hidden(element: Element): boolean {
  return element.getAttribute('aria-hidden') === 'true' || element.hasAttribute('hidden') || (element instanceof HTMLElement && element.style.display === 'none');
}

function text(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof Element) || hidden(node)) return '';
  const label = node.getAttribute('aria-label');
  if (label !== null && node !== node.ownerDocument.body) return label;
  return [...node.childNodes].map(text).join('');
}

function name(element: Element, as: string): string {
  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy !== null) {
    return labelledBy
      .split(/\s+/)
      .map((id) => element.ownerDocument.getElementById(id))
      .map((target) => (target === null ? '' : [...target.childNodes].map(text).join('')))
      .join(' ');
  }
  const label = element.getAttribute('aria-label');
  if (label !== null) return label;
  if (NAMED_BY_TEXT.has(as)) return [...element.childNodes].map(text).join('');
  return '';
}

function states(element: Element, as: string): string[] {
  const out: string[] = [];
  const level = /^H([1-6])$/.exec(element.tagName)?.[1] ?? element.getAttribute('aria-level');
  if (as === 'heading' && level) out.push(`level=${level}`);
  const current = element.getAttribute('aria-current');
  if (current !== null && current !== 'false') out.push(`current=${current}`);
  const pressed = element.getAttribute('aria-pressed');
  if (pressed !== null) out.push(`pressed=${pressed}`);
  const expanded = element.getAttribute('aria-expanded');
  if (expanded !== null) out.push(`expanded=${expanded}`);
  if (element.getAttribute('aria-selected') === 'true') out.push('selected');
  const checked = element.getAttribute('aria-checked') ?? (element instanceof HTMLInputElement && element.type === 'checkbox' ? String(element.checked) : null);
  if (checked !== null) out.push(`checked=${checked}`);
  return out;
}

export interface AriaOptions {
  /** Elements whose subtree is one line, `- <label>`, instead of its content. */
  readonly skip?: Readonly<Record<string, string>>;
}

/** The snapshot of `root`, one line per element worth one. */
export function ariaSnapshot(root: Element, options: AriaOptions = {}): string {
  const lines: string[] = [];
  const walk = (element: Element, depth: number) => {
    if (hidden(element)) return;
    for (const [selector, label] of Object.entries(options.skip ?? {})) {
      if (element.matches(selector)) {
        lines.push(`${'  '.repeat(depth)}- ${label}`);
        return;
      }
    }
    const as = role(element);
    const shown = as !== undefined && SHOWN.has(as);
    if (shown) {
      const accessible = name(element, as).replace(/\s+/g, ' ').trim();
      const extra = states(element, as);
      lines.push(`${'  '.repeat(depth)}- ${as}${accessible ? ` "${accessible}"` : ''}${extra.map((s) => ` [${s}]`).join('')}`);
    }
    // Links, buttons and headings are leaves: their text is their name.
    if (shown && NAMED_BY_TEXT.has(as)) return;
    for (const child of element.children) walk(child, shown ? depth + 1 : depth);
  };
  walk(root, 0);
  return lines.join('\n');
}
