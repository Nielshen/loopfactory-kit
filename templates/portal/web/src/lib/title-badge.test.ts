import { afterEach, describe, expect, test } from 'bun:test';
import { screen, waitFor } from '@testing-library/react';
import { renderConsole } from '../../test/render';
import { badgeTitle, faviconSvg, showBadge } from './title-badge';

const icon = () => document.head.querySelector<HTMLLinkElement>('link[rel~="icon"]');

afterEach(() => {
  for (const link of document.head.querySelectorAll('link[rel~="icon"]')) link.remove();
  document.title = '';
});

describe('the title', () => {
  test('counts in front, once, and goes at 0', () => {
    expect(badgeTitle('Konsole', 3)).toBe('(3) Konsole');
    expect(badgeTitle('(3) Konsole', 4)).toBe('(4) Konsole');
    expect(badgeTitle('(4) Konsole', 0)).toBe('Konsole');
    expect(badgeTitle('Konsole', 120)).toBe('(99+) Konsole');
    expect(badgeTitle('(99+) Konsole', 1)).toBe('(1) Konsole');
  });
});

describe('the icon', () => {
  test('a dot while something waits; none at 0', () => {
    expect(faviconSvg(true)).toContain('<circle');
    expect(faviconSvg(false)).not.toContain('<circle');
  });

  test('the console keeps one icon link of its own', () => {
    document.title = 'Konsole';
    showBadge(2);
    showBadge(3);
    const links = document.head.querySelectorAll('link[rel~="icon"]');
    expect(links).toHaveLength(1);
    expect(document.title).toBe('(3) Konsole');
    expect(decodeURIComponent(icon()?.getAttribute('href') ?? '')).toContain('<circle');
    showBadge(0);
    expect(document.title).toBe('Konsole');
    expect(decodeURIComponent(icon()?.getAttribute('href') ?? '')).not.toContain('<circle');
  });

  test('a page with an icon of its own keeps it; the title still counts', () => {
    const own = document.createElement('link');
    own.rel = 'icon';
    own.href = '/brand.svg';
    document.head.append(own);
    document.title = 'Shop';
    showBadge(2);
    expect(document.head.querySelectorAll('link[rel~="icon"]')).toHaveLength(1);
    expect(own.getAttribute('href')).toBe('/brand.svg');
    expect(document.title).toBe('(2) Shop');
  });

  test('a colour token that could break out of the icon is not used', () => {
    document.documentElement.style.setProperty('--primary', '"/><script>x</script>');
    try {
      showBadge(1);
      expect(decodeURIComponent(icon()?.getAttribute('href') ?? '')).not.toContain('script');
    } finally {
      document.documentElement.style.removeProperty('--primary');
    }
  });
});

describe('in the console', () => {
  test('the tab title and the icon count what is with me, as the navigation does', async () => {
    document.title = 'Konsole';
    const view = renderConsole('/projekte');
    await waitFor(() => expect(screen.getByRole('link', { name: /^Chat/ }).textContent).toBe('Chat5'));
    expect(document.title).toBe('(5) Konsole');
    expect(decodeURIComponent(icon()?.getAttribute('href') ?? '')).toContain('<circle');
    view.unmount();
    expect(document.title).toBe('Konsole');
  });
});
