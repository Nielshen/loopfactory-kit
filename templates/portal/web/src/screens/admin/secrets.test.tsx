import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FetchLike } from '@/dev/fixture-fetch';
import { a11yViolations, asSession, renderConsole, withFeatures, type DemoUser, type RenderOptions } from '../../../test/render';

const PATH = '/api/v1/secrets';
/** Typed in every test below; no page, address, storage or log line may hold it. */
const VALUE = 'sk-example-4242';

const withSecrets = (user: DemoUser = 'mara') => withFeatures(['chat', 'offen', 'projects', 'monitoring', 'secrets'], user);

/** Watches what is sent, and answers it instead of the responder when `answer` says how. */
function watched(answer?: (sent: number) => Response | undefined | Promise<Response | undefined>) {
  const bodies: Record<string, unknown>[] = [];
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) => {
      if (url !== PATH) return fetch(url, init);
      bodies.push(JSON.parse(String(init.body)));
      return (await answer?.(bodies.length)) ?? fetch(url, init);
    };
  return { wrap, bodies };
}

const refusal = (status: number, code: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { code, message: `upstream text ${VALUE}`, requestId: 'req-secret' } }), { status, headers: { 'content-type': 'application/json', ...headers } });

const open = (options: RenderOptions = {}) => renderConsole('/verwaltung/secrets', { overrides: withSecrets(), ...options });
const value = () => screen.getByLabelText<HTMLInputElement | HTMLTextAreaElement>('Neuer Wert');
const button = (name: string) => screen.getByRole('button', { name });
const outcome = async (kind: string) => {
  await waitFor(() => expect(document.querySelector('[data-outcome]')?.getAttribute('data-outcome')).toBe(kind));
  return document.querySelector('[data-outcome]')?.textContent ?? '';
};

async function fill(user: ReturnType<typeof userEvent.setup>, name = 'mail-key') {
  await user.selectOptions(await screen.findByLabelText('App'), 'shop');
  await user.selectOptions(screen.getByLabelText('Umgebung'), 'prod');
  await user.type(screen.getByLabelText('Name des Secrets'), name);
  await user.type(value(), VALUE);
}

/** Everything a page can keep a text in, the fields' values included. */
function kept(): string {
  const fields = [...document.querySelectorAll<HTMLInputElement>('input, textarea')].map((f) => f.value);
  return [document.documentElement.outerHTML, ...fields, window.location.href, JSON.stringify(window.history.state), JSON.stringify({ ...window.localStorage }), JSON.stringify({ ...window.sessionStorage })].join('\n');
}

const spies: { mockRestore(): void; mock: { calls: unknown[][] } }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

describe('Secrets', () => {
  test('is a form with one button, and says neither which secrets there are nor since when', async () => {
    open();
    expect(await screen.findByRole('heading', { name: 'Secrets', level: 1 })).toBeTruthy();
    const form = await screen.findByRole('region', { name: 'Wert setzen' });
    const buttons = within(form).getAllByRole('button').map((b) => b.textContent);
    expect(buttons).toEqual(['Eine Zeile', 'Mehrere Zeilen', 'Setzen']);
    expect(within(form).queryByRole('list')).toBeNull();
    // The apps the portal knows; the platform's own project is none.
    expect([...screen.getByLabelText<HTMLSelectElement>('App').options].map((o) => o.text)).toEqual(['Bitte wählen', 'Mara B2B', 'Shop', 'Lager']);
    expect(await a11yViolations()).toEqual([]);
  });

  test('sets a value: sent once, in place of version 0, and gone from the page before the answer', async () => {
    const user = userEvent.setup();
    let answer: () => void = () => {};
    const held = new Promise<undefined>((resolve) => (answer = () => resolve(undefined)));
    const { wrap, bodies } = watched(() => held);
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) spies.push(spyOn(console, level));
    open({ wrap });
    await fill(user);
    expect(kept().split(VALUE)).toHaveLength(2); // the field's own value, and nothing else
    await user.click(button('Setzen'));
    expect(bodies).toEqual([{ project: 'shop', env: 'prod', name: 'mail-key', version: 0, value: VALUE }]);
    expect(value().value).toBe('');
    expect(kept()).not.toContain(VALUE);
    // A second click while it is on its way sends nothing, not even another value.
    await user.type(value(), 'another');
    await user.click(button('Wird gesetzt …'));
    expect(bodies).toHaveLength(1);
    await act(async () => answer());
    const said = await outcome('set');
    expect(said).toContain('Gesetzt: mail-key in prod von shop, jetzt Version 1.');
    expect(said).toContain('in etwa sieben Minuten');
    expect(said).toContain('neu gestartet');
    expect(said).toContain('zieh den alten Schlüssel dort zurück');
    expect(kept()).not.toContain(VALUE);
    expect(JSON.stringify(spies.map((s) => s.mock.calls))).not.toContain(VALUE);
    expect(await a11yViolations()).toEqual([]);
  });

  test('the version it was told itself is what the next one replaces, for that place only', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched();
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    await outcome('set');
    expect(screen.getByText('Ersetzt Version 1, die du hier gesetzt hast.')).toBeTruthy();
    await user.type(value(), VALUE);
    await user.click(button('Ersetzen'));
    expect(await outcome('set')).toContain('Version 2');
    expect(bodies.map((b) => b['version'])).toEqual([0, 1]);
    await user.selectOptions(screen.getByLabelText('Umgebung'), 'dev');
    expect(button('Setzen')).toBeTruthy();
    expect(document.querySelector('[data-outcome]')).toBeNull();
  });

  test('a value that is there already is replaced only by the second button, with its version named', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched((n) => (n < 3 ? refusal(409, 'conflict') : undefined) ?? new Response('{"version":8}', { headers: { 'content-type': 'application/json' } }));
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    expect(await outcome('taken')).toContain('Für mail-key in prod von shop gibt es schon einen Wert. Trotzdem ersetzen?');
    expect(screen.queryByRole('button', { name: 'Setzen' })).toBeNull();
    expect(value().value).toBe('');
    expect(await a11yViolations()).toEqual([]);
    // Neither without the value typed again nor without a version.
    await user.click(button('Trotzdem ersetzen'));
    expect(screen.getByText('Der Wert fehlt.')).toBeTruthy();
    expect(screen.getByText('Eine ganze Zahl ab 1.')).toBeTruthy();
    expect(bodies).toHaveLength(1);
    await user.type(value(), VALUE);
    await user.type(screen.getByLabelText('Version, die ersetzt wird'), '6');
    await user.click(button('Trotzdem ersetzen'));
    expect(await outcome('taken')).toContain('hat jetzt eine andere Version als 6');
    await user.type(value(), VALUE);
    await user.type(screen.getByLabelText('Version, die ersetzt wird'), '7');
    await user.click(button('Trotzdem ersetzen'));
    expect(await outcome('set')).toContain('Version 8');
    expect(bodies.map((b) => b['version'])).toEqual([0, 6, 7]);
  });

  test('somebody was faster: says so, and offers the second button', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched((n) => (n === 2 ? refusal(409, 'conflict') : undefined));
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    await outcome('set');
    await user.type(value(), VALUE);
    await user.click(button('Ersetzen'));
    expect(await outcome('taken')).toContain('wurde neu gesetzt, nachdem du diese Seite geöffnet hast. Trotzdem ersetzen?');
    expect(button('Trotzdem ersetzen')).toBeTruthy();
    expect(bodies).toHaveLength(2);
  });

  test.each<[string, () => Response | Promise<Response>]>([
    ['the server gave up waiting', () => refusal(504, 'timeout')],
    ['the store did not say', () => refusal(503, 'unavailable', { 'retry-after': '0' })],
    ['an unreadable answer', () => new Response('<html>', { status: 200 })],
    ['no answer', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('an unknown outcome is said as one and never sent again by itself: %s', async (_, answer) => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched((n) => (n === 1 ? answer() : refusal(409, 'conflict')));
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    const said = await outcome('unknown');
    expect(said).toContain('Unklar: mail-key in prod von shop kann gesetzt sein oder nicht.');
    expect(said).not.toContain('Nicht gesetzt');
    expect(kept()).not.toContain(VALUE);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(bodies).toHaveLength(1);
    // Set again by hand, with the same version: if the first arrived, the platform says so.
    await user.type(value(), VALUE);
    await user.click(button('Setzen'));
    expect(await outcome('taken')).toContain('Das kann dein eigener Versuch von eben sein');
    expect(bodies.map((b) => b['version'])).toEqual([0, 0]);
  });

  test.each<[number, string, Record<string, string>, string, string]>([
    [501, 'unavailable', {}, 'absent', 'nimmt von diesem Portal keine Secrets an'],
    [403, 'forbidden', {}, 'refused', 'Dafür fehlt dir die Berechtigung.'],
    [404, 'not-found', {}, 'refused', 'Das gibt es nicht'],
    [400, 'invalid', {}, 'refused', 'Die Eingabe passt nicht'],
    [429, 'rate-limited', { 'retry-after': '180' }, 'refused', 'Wieder möglich in etwa 3 Minuten.'],
  ])('%d is "not set", with the reason and without the server\'s text', async (status, code, headers, kind, reason) => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched(() => refusal(status, code, headers));
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    const said = await outcome(kind);
    expect(said).toStartWith('Nicht gesetzt');
    expect(said).toContain(reason);
    expect(value().value).toBe('');
    expect(kept()).not.toContain(VALUE);
    expect(kept()).not.toContain('upstream text');
    expect(bodies).toHaveLength(1);
  });

  test('sends nothing the platform would refuse, says what is wrong at its field and goes there', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched();
    open({ wrap });
    await screen.findByLabelText('App');
    await user.click(button('Setzen'));
    for (const text of ['Wähl die App.', 'Wähl die Umgebung.', 'Der Name fehlt.', 'Der Wert fehlt.']) expect(screen.getByText(text)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('App'));
    expect(await a11yViolations()).toEqual([]);
    await fill(user, 'Mail_Key');
    await user.click(button('Setzen'));
    const name = screen.getByLabelText('Name des Secrets');
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(name.getAttribute('aria-describedby')?.split(' ')[0] ?? '')?.textContent).toStartWith('Nur kleine Buchstaben');
    expect(bodies).toEqual([]);
  });

  test('hides what is typed and asks the browser neither to fill it in nor to keep it; Enter sends nothing', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched();
    open({ wrap });
    await fill(user);
    expect([value().getAttribute('type'), value().getAttribute('autocomplete'), value().getAttribute('name')]).toEqual(['password', 'new-password', null]);
    expect(value().closest('form')).toBeNull();
    await user.type(value(), '{Enter}');
    expect(bodies).toEqual([]);
    await user.click(button('Mehrere Zeilen'));
    const many = value();
    expect(many.tagName).toBe('TEXTAREA');
    expect([many.value, many.getAttribute('autocomplete'), many.getAttribute('name'), many.closest('form')]).toEqual(['', 'off', null, null]);
    expect(many.className).toContain('[-webkit-text-security:disc]');
  });

  test('a key file keeps its lines, and is not taken into the field of one line', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched();
    const key = '-----BEGIN-----\nabc\n-----END-----\n';
    open({ wrap });
    await fill(user);
    await user.clear(value());
    await user.click(value());
    await user.paste(key);
    expect(value().value).toBe('');
    expect(screen.getByText(/Wähl „Mehrere Zeilen“/)).toBeTruthy();
    await user.click(button('Mehrere Zeilen'));
    await user.click(value());
    await user.paste(key);
    await user.click(button('Setzen'));
    await outcome('set');
    expect(bodies.map((b) => b['value'])).toEqual([key]);
    expect(value().value).toBe('');
  });
});

describe('who sees Secrets', () => {
  test('without the feature there is no entry and no page', async () => {
    renderConsole('/verwaltung/secrets', { overrides: withFeatures(['chat', 'offen', 'projects', 'costs']) });
    expect(await screen.findByRole('heading', { name: /nicht gefunden|gibt es nicht/i })).toBeTruthy();
    expect(screen.queryByLabelText('Neuer Wert')).toBeNull();
  });

  test('a session without the permission gets no form, even with the feature', async () => {
    const account = withSecrets();
    const session = asSession(account['session']);
    open({ overrides: { ...account, session: { ...session, permissions: session.permissions.filter((p) => p !== 'secrets.set') } } });
    expect(await screen.findByRole('heading', { name: 'Kein Zugriff auf die Secrets' })).toBeTruthy();
    expect(screen.queryByLabelText('Neuer Wert')).toBeNull();
  });

  test('without an app there is nothing to set', async () => {
    open({ overrides: { ...withSecrets(), projects: { items: [] } } });
    expect(await screen.findByText('Noch keine App')).toBeTruthy();
    expect(screen.queryByLabelText('Neuer Wert')).toBeNull();
  });
});
