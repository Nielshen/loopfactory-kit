import { describe, expect, test } from 'bun:test';
import { href, interceptLinks, isConsolePath, loginHref, navigate, parsePath, pathOf, placeOf, safeReturnTo, to, upgradeHashLink, type Route } from './router';

/** Every kind of route, with ids that need encoding. */
const ROUTES: readonly Route[] = [
  { name: 'chat' },
  { name: 'offen' },
  { name: 'channel', channel: 'mara-b2b' },
  { name: 'channel', channel: 'mara-b2b', message: 'm-42' },
  { name: 'channel', channel: 'größe und/oder?', message: 'a#b' },
  { name: 'projects' },
  { name: 'project', project: 'shop', tab: 'ueberblick' },
  { name: 'project', project: 'shop', tab: 'monitoring' },
  { name: 'project', project: 'plattform', tab: 'sicherheit' },
  { name: 'project', project: 'a b%c', tab: 'monitoring' },
  { name: 'project', project: 'shop.de', tab: 'ueberblick' },
  { name: 'channel', channel: 'c.1', message: 'm.2' },
  { name: 'admin', page: 'v1.2' },
  { name: 'admin', page: 'team' },
  { name: 'entry', entry: 'dateien' },
  { name: 'entry', entry: 'bestellungen' },
];

describe('The route table', () => {
  test('round-trips: a route is its path is the route', () => {
    for (const route of ROUTES) {
      const path = pathOf(route);
      expect(parsePath(path)).toEqual(route);
      expect(pathOf(parsePath(path))).toBe(path);
    }
  });

  test('has the paths of section 2.3', () => {
    expect(ROUTES.slice(0, 4).map(pathOf)).toEqual(['/chat', '/chat/offen', '/chat/mara-b2b', '/chat/mara-b2b/m-42']);
    expect(pathOf({ name: 'projects' })).toBe('/projekte');
    expect(pathOf({ name: 'project', project: 'shop', tab: 'ueberblick' })).toBe('/projekte/shop');
    expect(pathOf({ name: 'project', project: 'shop', tab: 'monitoring' })).toBe('/projekte/shop/monitoring');
    expect(pathOf({ name: 'admin', page: 'team' })).toBe('/verwaltung/team');
    expect(pathOf({ name: 'channel', channel: 'a/b' })).toBe('/chat/a%2Fb');
  });

  test('a last id with a dot ends in /, so the component serves the page, not a 404', () => {
    expect(pathOf({ name: 'project', project: 'shop.de', tab: 'ueberblick' })).toBe('/projekte/shop.de/');
    expect(pathOf({ name: 'project', project: 'shop.de', tab: 'monitoring' })).toBe('/projekte/shop.de/monitoring');
    expect(pathOf({ name: 'channel', channel: 'c', message: 'm.2' })).toBe('/chat/c/m.2/');
    expect(to('projekte/shop.de')).toBe('/projekte/shop.de/');
    expect(isConsolePath('/projekte/shop.de/')).toBe(true);
    // The component's own rule: any dot in the last segment is a file.
    expect(isConsolePath('/projekte/shop.de')).toBe(false);
  });

  test('reads aliases and trailing slashes as the canonical route', () => {
    expect(parsePath('/')).toEqual({ name: 'root' });
    expect(parsePath('/projekte/shop/ueberblick')).toEqual({ name: 'project', project: 'shop', tab: 'ueberblick' });
    expect(parsePath('/chat/')).toEqual({ name: 'chat' });
    expect(parsePath('//projekte//shop/')).toEqual({ name: 'project', project: 'shop', tab: 'ueberblick' });
  });

  test('knows what it does not know', () => {
    for (const path of ['/chat/offen/x', '/verwaltung', '/verwaltung/a/b', '/projekte/a/b/c', '/auth', '/api', '/dateien/x', '/chat/%E0%A4%A']) {
      expect(parsePath(path)).toEqual({ name: 'not-found' });
    }
  });

  test('a link carries its query and fragment', () => {
    expect(href({ name: 'project', project: 'shop', tab: 'monitoring' }, { range: '24h' }, 'http_p95')).toBe('/projekte/shop/monitoring?range=24h#http_p95');
    expect(to('chat/mara-b2b', { frage: 'Wo?' })).toBe('/chat/mara-b2b?frage=Wo%3F');
    const place = placeOf('/projekte/shop/monitoring', '?range=24h', '#http%20p95');
    expect(place.route).toEqual({ name: 'project', project: 'shop', tab: 'monitoring' });
    expect(place.query.get('range')).toBe('24h');
    expect(place.fragment).toBe('http p95');
  });
});

describe('return_to', () => {
  test('is a relative path with one leading slash, else /', () => {
    expect(safeReturnTo('/projekte/shop/monitoring?range=7d#http_p95')).toBe('/projekte/shop/monitoring?range=7d#http_p95');
    expect(safeReturnTo('/chat/mara-b2b/m-1')).toBe('/chat/mara-b2b/m-1');
    for (const evil of ['//evil.test/x', '/chat/..//evil.test/x', '/a/b/../..//evil.test', '/\\evil.test', 'https://evil.test/', 'javascript:alert(1)', 'chat', '', '/\tchat', '/auth/logout', '/api/v1/session', '/assets/x.js']) {
      expect(safeReturnTo(evil)).toBe('/');
    }
  });

  test('the sign-in link carries the place, encoded', () => {
    expect(loginHref('/projekte/shop/monitoring#http_p95')).toBe('/auth/login?return_to=%2Fprojekte%2Fshop%2Fmonitoring%23http_p95');
    expect(loginHref('//evil.test')).toBe('/auth/login?return_to=%2F');
  });
});

describe('Navigation in the page', () => {
  test('console paths stay in the page; the component serves the rest', () => {
    expect(['/chat', '/projekte/shop', '/', '/verwaltung/team'].every(isConsolePath)).toBe(true);
    expect(['/auth/login', '/api/v1/session', '/theme.js', '/assets/index.css', '/auth'].some(isConsolePath)).toBe(false);
  });

  test('navigate pushes an entry; replace does not', () => {
    window.history.replaceState(null, '', '/chat');
    const before = window.history.length;
    navigate('/projekte');
    expect(window.location.pathname).toBe('/projekte');
    expect(window.history.length).toBe(before + 1);
    navigate('/projekte/shop', { replace: true });
    expect(window.location.pathname).toBe('/projekte/shop');
    expect(window.history.length).toBe(before + 1);
  });

  test('a plain click on a console link stays in the page; modifiers, targets and the login do not', () => {
    window.history.replaceState(null, '', '/chat');
    const stop = interceptLinks();
    const link = (attrs: Record<string, string>) => {
      const a = document.createElement('a');
      for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
      a.textContent = 'x';
      document.body.append(a);
      return a;
    };
    const click = (a: HTMLAnchorElement, init: MouseEventInit = {}) => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
      // Keep happy-dom from following the link: only the interceptor's decision is under test.
      window.addEventListener('click', (e) => e.preventDefault(), { once: true });
      a.dispatchEvent(event);
      return event;
    };
    try {
      click(link({ href: '/projekte/shop' }));
      expect(window.location.pathname).toBe('/projekte/shop');
      click(link({ href: '/chat' }), { metaKey: true });
      click(link({ href: '/chat', target: '_blank' }));
      click(link({ href: '/chat', download: '' }));
      click(link({ href: '/auth/login?return_to=%2F' }));
      click(link({ href: 'https://example.test/chat' }));
      expect(window.location.pathname).toBe('/projekte/shop');
    } finally {
      stop();
      document.body.replaceChildren();
    }
  });

  test('an old hash link becomes its path', () => {
    window.history.replaceState(null, '', '/#/projekte/shop/monitoring?range=7d');
    upgradeHashLink();
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe('/projekte/shop/monitoring?range=7d');
    for (const evil of ['/#//evil.test', '/#/chat/..//evil.test/x']) {
      window.history.replaceState(null, '', evil);
      upgradeHashLink();
      expect(window.location.pathname).toBe('/');
    }
  });

  test('an old message link (?m=) becomes the message path', () => {
    window.history.replaceState(null, '', '/#/chat/mara-b2b?m=m-5&frage=Wo');
    upgradeHashLink();
    expect(`${window.location.pathname}${window.location.search}`).toBe('/chat/mara-b2b/m-5?frage=Wo');
  });
});
