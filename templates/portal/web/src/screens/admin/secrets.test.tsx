import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FetchLike } from '@/dev/fixture-fetch';
import { ownerOf } from '@/lib/secret-log';
import { navigate } from '@/router';
import { SIGN_OUT_CHANNEL } from '@/runtime';
import { a11yViolations, asSession, renderConsole, withFeatures, type DemoUser, type RenderOptions } from '../../../test/render';

const PATH = '/api/v1/secrets';
/** Typed in every test below; no page, address, storage or log line may hold it. */
const VALUE = 'sk-example-4242';

/** On a platform that does not tell which secrets are set; `secret-list.test.tsx` has the other. */
const withSecrets = (user: DemoUser = 'mara') => {
  const account = withFeatures(['chat', 'offen', 'projects', 'monitoring', 'secrets'], user);
  const session = asSession(account['session']);
  return { ...account, session: { ...session, permissions: session.permissions.filter((p) => p !== 'secrets.list') } };
};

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
  Reflect.deleteProperty(navigator, 'onLine');
});

describe('Secrets', () => {
  test('without a list it is a form with one button, and says that it cannot tell which secrets are set', async () => {
    open();
    expect(await screen.findByRole('heading', { name: 'Secrets', level: 1 })).toBeTruthy();
    const form = await screen.findByRole('region', { name: 'Wert setzen' });
    const buttons = within(form).getAllByRole('button').map((b) => b.textContent);
    expect(buttons).toEqual(['Eine Zeile', 'Mehrere Zeilen', 'Setzen']);
    expect(within(form).queryByRole('list')).toBeNull();
    expect(within(form).getByText(/^Diese Plattform zeigt noch nicht, welche Secrets gesetzt sind/)).toBeTruthy();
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
    expect(await outcome('taken')).toContain('wurde neu gesetzt, nachdem du hier zuletzt einen Wert gesetzt hast. Trotzdem ersetzen?');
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
    const taken = await outcome('taken');
    expect(taken).toContain('Das kann dein eigener Versuch von vorhin sein');
    // The version to name now, which nobody saw.
    expect(taken).toContain('War es dein Versuch, ist es Version 1.');
    expect(bodies.map((b) => b['version'])).toEqual([0, 0]);
  });

  test.each<[number, string, Record<string, string>, string, string]>([
    [501, 'unavailable', {}, 'absent', 'nimmt von diesem Portal keine Secrets an'],
    [401, 'unauthenticated', {}, 'refused', 'Sitzung abgelaufen'],
    [403, 'forbidden', {}, 'refused', 'Dafür fehlt dir die Berechtigung.'],
    [404, 'not-found', {}, 'refused', 'Hier werden keine Secrets angenommen, oder die laufende Version der App fragt nicht nach diesem Namen.'],
    [424, 'timeout', {}, 'refused', 'Deine Anmeldung ließ sich gerade nicht prüfen'],
    [400, 'invalid', {}, 'refused', 'Die Eingabe passt nicht'],
    [429, 'rate-limited', { 'retry-after': '180' }, 'refused', 'Wieder möglich in etwa 3 Minuten.'],
  ])('%d is "not set", with the reason and without the server\'s text', async (status, code, headers, kind, reason) => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched(() => refusal(status, code, headers));
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    const said = await outcome(kind);
    expect(said).toStartWith('Dieser Versuch hat nichts gesetzt: mail-key in prod von shop.');
    expect(said).toContain(reason);
    if (status !== 401) expect(value().value).toBe('');
    expect(kept()).not.toContain(VALUE);
    expect(kept()).not.toContain('upstream text');
    expect(bodies).toHaveLength(1);
  });

  test.each<[number, string]>([
    [429, 'rate-limited'],
    [501, 'unavailable'],
    [403, 'forbidden'],
  ])('%d after an unknown outcome is about this attempt only: the one before stays open', async (status, code) => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched((n) => [refusal(504, 'timeout'), refusal(status, code), refusal(409, 'conflict')][n - 1]);
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    await outcome('unknown');
    await user.type(value(), VALUE);
    await user.click(button('Setzen'));
    const said = await outcome(status === 501 ? 'absent' : 'refused');
    expect(said).toStartWith('Dieser Versuch hat nichts gesetzt: mail-key in prod von shop.');
    expect(said).toContain('Ein früherer Versuch ist weiter offen');
    expect(said).not.toContain('Nicht gesetzt');
    await user.type(value(), VALUE);
    await user.click(button('Setzen'));
    expect(await outcome('taken')).toContain('War es dein Versuch, ist es Version 1.');
    expect(bodies.map((b) => b['version'])).toEqual([0, 0, 0]);
  });

  test('a version typed for an attempt that stayed open is named again, without a claim that this tab set it', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched((n) => [refusal(409, 'conflict'), refusal(504, 'timeout'), refusal(409, 'conflict')][n - 1]);
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    await outcome('taken');
    await user.type(value(), VALUE);
    await user.type(screen.getByLabelText('Version, die ersetzt wird'), '6');
    await user.click(button('Trotzdem ersetzen'));
    await outcome('unknown');
    expect(screen.queryByText(/die du hier gesetzt hast/)).toBeNull();
    await user.type(value(), VALUE);
    await user.click(button('Ersetzen'));
    const said = await outcome('taken');
    expect(said).toContain('hat jetzt eine andere Version als 6');
    expect(said).toContain('War es dein Versuch, ist es Version 7.');
    expect(bodies.map((b) => b['version'])).toEqual([0, 6, 6]);
  });

  test('what an answer settled is not brought up again: neither the version nor the open attempt', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched((n) => [refusal(504, 'timeout'), refusal(409, 'conflict'), refusal(409, 'conflict')][n - 1]);
    open({ wrap });
    await fill(user);
    for (const kind of ['unknown', 'taken']) {
      if (kind === 'taken') await user.type(value(), VALUE);
      await user.click(button('Setzen'));
      await outcome(kind);
    }
    await user.type(value(), VALUE);
    await user.type(screen.getByLabelText('Version, die ersetzt wird'), '4');
    await user.click(button('Trotzdem ersetzen'));
    await waitFor(() => expect(bodies).toHaveLength(3));
    await screen.findByText(/hat jetzt eine andere Version als 4/);
    expect(await outcome('taken')).not.toContain('dein eigener Versuch');
  });

  test('the field is a new one after each value sent, so that its undo brings nothing back', async () => {
    const user = userEvent.setup();
    open({ wrap: watched().wrap });
    await fill(user);
    const before = value();
    await user.click(button('Setzen'));
    await outcome('set');
    expect(value() === before).toBe(false);
    expect([before.isConnected, before.value]).toEqual([false, '']);
  });

  test('without a connection nothing is sent, by neither button', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched(() => refusal(409, 'conflict'));
    open({ wrap });
    await fill(user);
    let there = true;
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => there });
    const connected = (is: boolean) => {
      there = is;
      act(() => void window.dispatchEvent(new Event(is ? 'online' : 'offline')));
    };
    connected(false);
    await user.click(button('Setzen'));
    expect(screen.getByText(/gerade lässt sich nichts setzen/)).toBeTruthy();
    expect(bodies).toEqual([]);
    connected(true);
    await user.click(button('Setzen'));
    await outcome('taken');
    await user.type(value(), VALUE);
    await user.type(screen.getByLabelText('Version, die ersetzt wird'), '1');
    connected(false);
    await user.click(button('Trotzdem ersetzen'));
    expect(bodies).toHaveLength(1);
  });

  test('when one button takes the place of the other, the focus goes to the value, unless somebody moved it', async () => {
    const user = userEvent.setup();
    let answer: () => void = () => {};
    const { wrap } = watched((n) => (n === 1 ? refusal(409, 'conflict') : n === 2 ? new Response('{"version":2}', { headers: { 'content-type': 'application/json' } }) : new Promise((resolve) => (answer = () => resolve(refusal(409, 'conflict'))))));
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    await outcome('taken');
    expect(document.activeElement === value()).toBe(true);
    await user.type(value(), VALUE);
    await user.type(screen.getByLabelText('Version, die ersetzt wird'), '1');
    await user.click(button('Trotzdem ersetzen'));
    await outcome('set');
    expect(document.activeElement === value()).toBe(true);
    await user.type(value(), VALUE);
    await user.click(button('Ersetzen'));
    screen.getByLabelText('App').focus();
    await act(async () => answer());
    await outcome('taken');
    expect(document.activeElement === screen.getByLabelText('App')).toBe(true);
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
    // Said at once: the field looks as if nothing had happened.
    expect(screen.getByRole('alert').textContent).toContain('Wähl „Mehrere Zeilen“');
    await user.type(value(), 'x');
    expect(screen.queryByRole('alert')).toBeNull();
    await user.clear(value());
    // Dropped by the mouse, it is held back the same way; a text of one line is not.
    const drop = (text: string) => {
      const event = createEvent.drop(value(), { dataTransfer: { getData: () => text } });
      fireEvent(value(), event);
      return event.defaultPrevented;
    };
    expect([drop('one line\n'), screen.queryByRole('alert')]).toEqual([false, null]);
    expect(drop(key)).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('Wähl „Mehrere Zeilen“');
    await user.click(button('Mehrere Zeilen'));
    await user.click(value());
    await user.paste(key);
    await user.click(button('Setzen'));
    await outcome('set');
    expect(bodies.map((b) => b['value'])).toEqual([key]);
    expect(value().value).toBe('');
  });
});

describe('what is known of a value sent, without the form', () => {
  /** A responder whose answer to the send, and whose session, the test decides while it runs. */
  function staged() {
    let settle: (answer: Response | undefined) => void = () => {};
    const { wrap, bodies } = watched(() => new Promise((resolve) => (settle = resolve)));
    let session: (() => Response) | null = null;
    return {
      bodies,
      wrap:
        (fetch: FetchLike): FetchLike =>
        async (url, init) =>
          url !== PATH && session !== null && (url === '/api/v1/session' || session().status === 401) ? session() : wrap(fetch)(url, init),
      answer: (response?: Response) => act(async () => settle(response)),
      /** From now on the session is this one, or has ended; the console hears of it on focus. */
      become(next: Record<string, unknown> | null) {
        session = () => (next === null ? refusal(401, 'unauthenticated') : new Response(JSON.stringify(next), { headers: { 'content-type': 'application/json' } }));
        act(() => void window.dispatchEvent(new Event('focus')));
      },
    };
  }
  const go = (path: string) => act(() => navigate(path));
  const away = async () => {
    go('/projekte');
    await screen.findByRole('heading', { name: 'Projekte', level: 1 });
  };
  const mara = () => asSession(withSecrets()['session']);
  const recordOf = (runtime: ReturnType<typeof open>['runtime']) => runtime.secretLog.read(ownerOf(mara()));
  /** The record as text; a `Map` alone would print as `{}`. */
  const written = (runtime: ReturnType<typeof open>['runtime']) => JSON.stringify(recordOf(runtime), (_, v: unknown) => (v instanceof Map ? [...v] : v));

  test('somebody who left during a send reads on return that it is under way, then what became of it', async () => {
    const user = userEvent.setup();
    const { wrap, bodies, answer } = staged();
    const { runtime } = open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    await away();
    go('/verwaltung/secrets');
    expect(await screen.findByText('mail-key in prod von shop wird gerade gesetzt.')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Name des Secrets').value).toBe('mail-key');
    // Not a second time while the first is open.
    await user.type(value(), 'another');
    await user.click(button('Wird gesetzt …'));
    expect(bodies).toHaveLength(1);
    await away();
    await answer(refusal(504, 'timeout'));
    go('/verwaltung/secrets');
    expect(await outcome('unknown')).toContain('mail-key in prod von shop');
    expect(value().value).toBe('');
    // Another place: the open one is still named, below.
    await user.selectOptions(screen.getByLabelText('Umgebung'), 'dev');
    expect(document.querySelector('[data-outcome]')).toBeNull();
    expect(document.querySelector('[data-ledger]')?.textContent).toContain('mail-key in prod von shop: unklar, ob gesetzt');
    expect(written(runtime)).toContain('mail-key');
    expect(written(runtime)).not.toContain(VALUE);
    expect(kept()).not.toContain(VALUE);
    expect(await a11yViolations()).toEqual([]);
  });

  test('an answer that comes while the next name is typed stays, and offers nothing for that name', async () => {
    const user = userEvent.setup();
    const { wrap, answer } = staged();
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    const name = screen.getByLabelText<HTMLInputElement>('Name des Secrets');
    await user.clear(name);
    await user.type(name, 'pay');
    await answer(refusal(409, 'conflict'));
    await user.type(name, '-key');
    expect(name.value).toBe('pay-key');
    expect(await outcome('taken')).toContain('mail-key in prod von shop');
    expect(screen.queryByRole('button', { name: 'Trotzdem ersetzen' })).toBeNull();
  });

  test('back on the page after its app is gone: the form is empty, and the outcome still there', async () => {
    const user = userEvent.setup();
    const { runtime } = open({ wrap: watched().wrap });
    await fill(user);
    await user.click(button('Setzen'));
    await outcome('set');
    await away();
    const gone = { project: 'gone', env: 'prod', name: 'mail-key' };
    act(() => runtime.secretLog.writer(ownerOf(mara()))((all) => ({ ...all, outcome: all.outcome && { ...all.outcome, place: gone } })));
    go('/verwaltung/secrets');
    expect(await outcome('set')).toContain('von gone');
    expect(screen.getByLabelText<HTMLInputElement>('Name des Secrets').value).toBe('');
  });

  test('a session that ended before a replacement: the dialog names the version that is there, on every page', async () => {
    const user = userEvent.setup();
    const { wrap, bodies, answer, become } = staged();
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    await answer(new Response('{"version":8}', { headers: { 'content-type': 'application/json' } }));
    await outcome('set');
    await user.type(value(), VALUE);
    await user.click(button('Ersetzen'));
    await away();
    await answer(refusal(401, 'unauthenticated'));
    become(null);
    const dialog = await screen.findByRole('dialog', { name: 'Sitzung abgelaufen' });
    expect(await within(dialog).findByText('Dieser Versuch hat nichts gesetzt: mail-key in prod von shop.')).toBeTruthy();
    expect(within(dialog).getByText('mail-key in prod von shop: Version 8')).toBeTruthy();
    expect(bodies.map((b) => b['version'])).toEqual([0, 8]);
  });

  test('a version told is still the one replaced after somebody left the page', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched();
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    await outcome('set');
    await away();
    go('/verwaltung/secrets');
    await outcome('set');
    await user.type(value(), VALUE);
    await user.click(button('Ersetzen'));
    await waitFor(() => expect(bodies.map((b) => b['version'])).toEqual([0, 1]));
  });

  test('a session that ends during a send: the dialog says that the value is gone, and the outcome when it comes', async () => {
    const user = userEvent.setup();
    const { wrap, answer, become } = staged();
    const { runtime } = open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    become(null);
    const dialog = await screen.findByRole('dialog', { name: 'Sitzung abgelaufen' });
    expect(screen.queryByLabelText('Neuer Wert')).toBeNull();
    expect(await within(dialog).findByText(/Für den Wert eines Secrets gilt das nicht/)).toBeTruthy();
    expect(within(dialog).getByText('mail-key in prod von shop wird gerade gesetzt.')).toBeTruthy();
    await answer(new Response('{"version":8}', { headers: { 'content-type': 'application/json' } }));
    expect(await within(dialog).findByText('Gesetzt: mail-key in prod von shop, jetzt Version 8.')).toBeTruthy();
    expect(document.getElementById(dialog.getAttribute('aria-describedby') ?? '')?.textContent).toContain('jetzt Version 8');
    expect(written(runtime)).not.toContain(VALUE);
    expect(kept()).not.toContain(VALUE);
    expect(await a11yViolations()).toEqual([]);
    // Signed in again in another tab: the page is back, and still knows it.
    become(mara());
    // As the next pulse that succeeds does.
    act(() => runtime.cache.invalidate('/api/v1', true));
    await waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));
    await screen.findByLabelText('Neuer Wert');
    expect(await outcome('set')).toContain('jetzt Version 8');
  });

  test('elsewhere the dialog speaks of secrets only when some were sent', async () => {
    const { wrap, become } = staged();
    renderConsole('/projekte', { overrides: withSecrets(), wrap });
    await screen.findByRole('heading', { name: 'Projekte', level: 1 });
    become(null);
    const dialog = await screen.findByRole('dialog', { name: 'Sitzung abgelaufen' });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
    expect(dialog.textContent).not.toContain('Secret');
  });

  test.each<[string, () => Record<string, unknown>]>([
    ['another person', () => ({ ...mara(), user: { ...mara().user, id: 'u-other' } })],
    ['another organisation', () => ({ ...mara(), organisation: { ...mara().organisation, id: 'o-other' } })],
  ])('%s never sees it, nor does an answer that comes late bring it back', async (_, next) => {
    const user = userEvent.setup();
    const { wrap, bodies, answer, become } = staged();
    const { runtime } = open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    await answer();
    await outcome('set');
    await user.type(value(), VALUE);
    await user.click(button('Ersetzen'));
    expect(bodies).toHaveLength(2);
    become(next());
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('Name des Secrets').value).toBe(''));
    await answer();
    expect(kept()).not.toContain('mail-key in');
    expect([recordOf(runtime).outcome, recordOf(runtime).versions.size]).toEqual([null, 0]);
    // Nor is it there for the first one afterwards.
    become(mara());
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
    expect(kept()).not.toContain('mail-key in');
  });

  test('a sign-out that went through drops it, and tells the other tabs', async () => {
    const user = userEvent.setup();
    const assign = spyOn(window.location, 'assign').mockImplementation(() => {});
    spies.push(assign);
    let told = 0;
    const other = new BroadcastChannel(SIGN_OUT_CHANNEL);
    other.onmessage = () => (told += 1);
    const { runtime } = open({ wrap: watched().wrap });
    await fill(user);
    await user.click(button('Setzen'));
    await outcome('set');
    await user.click(screen.getByRole('button', { name: /^Konto: Mara Lindqvist/ }));
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Abmelden' }));
    await waitFor(() => expect([told, assign.mock.calls.length]).toEqual([1, 1]));
    expect(recordOf(runtime).outcome).toBeNull();
    expect(recordOf(runtime).versions.size).toBe(0);
    expect(kept()).not.toContain('mail-key');
    other.close();
  });

  test('a sign-out that failed keeps it, here and in the other tabs', async () => {
    const user = userEvent.setup();
    let told = 0;
    const other = new BroadcastChannel(SIGN_OUT_CHANNEL);
    other.onmessage = () => (told += 1);
    const sent = watched().wrap;
    const { runtime } = open({ wrap: (fetch) => async (url, init) => (url.endsWith('/auth/logout') ? refusal(503, 'unavailable') : sent(fetch)(url, init)) });
    await fill(user);
    await user.click(button('Setzen'));
    await outcome('set');
    await user.click(screen.getByRole('button', { name: /^Konto: Mara Lindqvist/ }));
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Abmelden' }));
    await waitFor(() => expect(document.querySelector('[data-state="sign-out-failed"]')).not.toBeNull());
    expect([told, recordOf(runtime).versions.size]).toEqual([0, 1]);
    other.close();
  });

  test('a sign-out in another tab drops it here', async () => {
    const user = userEvent.setup();
    const { runtime } = open({ wrap: watched().wrap });
    await fill(user);
    await user.click(button('Setzen'));
    await outcome('set');
    const other = new BroadcastChannel(SIGN_OUT_CHANNEL);
    await act(async () => {
      other.postMessage('');
      await waitFor(() => expect(recordOf(runtime).versions.size).toBe(0));
    });
    expect(document.querySelector('[data-outcome]')).toBeNull();
    other.close();
  });

  test('where the form is gone, it is said above what stands there instead', async () => {
    const user = userEvent.setup();
    const { wrap, answer, become } = staged();
    open({ wrap });
    await fill(user);
    await user.click(button('Setzen'));
    become({ ...mara(), permissions: mara().permissions.filter((p) => p !== 'secrets.set') });
    expect(await screen.findByRole('heading', { name: 'Kein Zugriff auf die Secrets' })).toBeTruthy();
    await answer(refusal(504, 'timeout'));
    expect(await outcome('unknown')).toContain('mail-key in prod von shop');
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
