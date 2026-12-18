/**
 * The Offen count outside the page (plan 3.6): the tab title "(3) Konsole"
 * and a dot on the favicon while something waits on the user. The console
 * owns one icon link of its own (`data-lf-badge`); a page that brings its
 * own icon keeps it, and only the title counts then.
 */
import { useEffect } from 'react';

const COUNTED = /^\(\d+\+?\) /;
const MARK = 'data-lf-badge';
const FALLBACK = { primary: '#0f766e', bad: '#dc2626' };

/** `title` with the count in front, "(3) Konsole"; the title alone at 0. */
export function badgeTitle(title: string, count: number): string {
  const base = title.replace(COUNTED, '');
  if (count <= 0) return base;
  return `(${count > 99 ? '99+' : String(count)}) ${base}`;
}

/** The icon: a rounded square, with a dot at the top right when `dot`. */
export function faviconSvg(dot: boolean, colors: { primary: string; bad: string } = FALLBACK): string {
  const ring = dot ? `<circle cx="25" cy="7" r="7" fill="${colors.bad}" stroke="#fff" stroke-width="2"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="2" y="2" width="28" height="28" rx="8" fill="${colors.primary}"/>${ring}</svg>`;
}

/** A colour token as the page has it now; the fallback where it has none or one an icon cannot carry. */
function token(doc: Document, name: string, fallback: string): string {
  const value = doc.defaultView?.getComputedStyle(doc.documentElement).getPropertyValue(name).trim() ?? '';
  return /^#[0-9a-f]{3,8}$|^(?:rgb|hsl|oklch|oklab)a?\([^"<>]*\)$/i.test(value) ? value : fallback;
}

/** Shows `count` in the title and on the console's icon. */
export function showBadge(count: number, doc: Document = document): void {
  const title = badgeTitle(doc.title, count);
  if (doc.title !== title) doc.title = title;
  const icons = [...doc.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')];
  if (icons.some((link) => !link.hasAttribute(MARK))) return;
  let link = icons[0];
  if (link === undefined) {
    link = doc.createElement('link');
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    link.setAttribute(MARK, '');
    doc.head.append(link);
  }
  const svg = faviconSvg(count > 0, { primary: token(doc, '--primary', FALLBACK.primary), bad: token(doc, '--bad', FALLBACK.bad) });
  const href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
}

/** Keeps the title and the icon at `count`; the title alone again when it goes. */
export function useTitleBadge(count: number): void {
  useEffect(() => {
    showBadge(count);
  }, [count]);
  useEffect(() => () => showBadge(0), []);
}
