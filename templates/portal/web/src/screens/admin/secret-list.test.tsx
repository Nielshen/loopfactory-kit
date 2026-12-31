import { describe, expect, test } from 'bun:test';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FetchLike } from '@/dev/fixture-fetch';
import { a11yViolations, asSession, renderConsole, withFeatures } from '../../../test/render';

const PATH = '/api/v1/secrets';
const VALUE = 'sk-example-4242';

/** Mara's session, but for the permissions in `without`. */
function account(without: readonly string[] = []) {
  const all = withFeatures(['chat', 'offen', 'projects', 'monitoring', 'secrets']);
  const session = asSession(all['session']);
  return { ...all, session: { ...session, permissions: session.permissions.filter((p) => !without.includes(p)) } };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refusal = (status: number, code: string) => json(status, { error: { code, message: 'upstream text', requestId: 'req-list' } });
const entry = (version: number, setAt?: string) => ({ name: 'payment-key', reason: 'Takes the payments.', version, ...(setAt === undefined ? {} : { setAt }) });

/** Watches both routes; `list` and `set` answer in place of the responder when they return something. */
function watched({ list, set }: { list?: (n: number) => Response | undefined | Promise<Response | undefined>; set?: (n: number) => Response | undefined } = {}) {
  const asked: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) => {
      if (url === PATH) {
        bodies.push(JSON.parse(String(init.body)));
        return set?.(bodies.length) ?? fetch(url, init);
      }
      if (!url.startsWith(`${PATH}?`)) return fetch(url, init);
      asked.push(url);
      return (await list?.(asked.length)) ?? fetch(url, init);
    };
  return { wrap, asked, bodies };
}

const open = (wrap: (fetch: FetchLike) => FetchLike, without: readonly string[] = []) => renderConsole('/verwaltung/secrets', { overrides: account(without), wrap });
async function pick(user: ReturnType<typeof userEvent.setup>) {
  await user.selectOptions(await screen.findByLabelText('App'), 'shop');
  await user.selectOptions(screen.getByLabelText('Umgebung'), 'prod');
}
const rows = async () => {
  const list = await screen.findByRole('list', { name: 'Secrets dieser App' });
  return within(list).getAllByRole('listitem').map((row) => row.textContent);
};
const value = () => screen.getByLabelText<HTMLInputElement>('Neuer Wert');
const button = (name: string) => screen.getByRole('button', { name });
const outcome = (kind: string) => waitFor(() => expect(document.querySelector('[data-outcome]')?.getAttribute('data-outcome')).toBe(kind));

describe('which secrets are set', () => {
  test('says it per secret once app and environment are chosen, the ones not set first', async () => {
    const user = userEvent.setup();
    const { wrap, asked } = watched({ list: () => json(200, { items: [entry(2, '2026-01-19T12:05:00Z'), { name: 'mail-key', reason: 'Sends mail.', version: 0 }, { name: 'old-key', reason: 'Was removed.', version: 4 }] }) });
    open(wrap);
    expect(await screen.findByText('Wähl App und Umgebung, dann siehst du, welche Secrets gesetzt sind.')).toBeTruthy();
    expect(asked).toEqual([]);
    await pick(user);
    expect(await rows()).toEqual([
      'mail-keySends mail.Noch nicht gesetzt',
      'old-keyWas removed.Nicht gesetzt, der letzte Wert wurde entfernt · Version 4',
      'payment-keyTakes the payments.Gesetzt am 19.1.2026 · Version 2',
    ]);
    expect(asked[0]).toBe(`${PATH}?project=shop&env=prod`);
    const names = [...screen.getByLabelText<HTMLSelectElement>('Name des Secrets').options].map((o) => o.text);
    expect(names).toEqual(['Bitte wählen', 'mail-key', 'old-key', 'payment-key']);
    expect(await a11yViolations()).toEqual([]);
  });

  test('a value set here replaces the version shown, and the list says so afterwards', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched();
    open(wrap);
    await pick(user);
    await rows();
    await user.selectOptions(screen.getByLabelText('Name des Secrets'), 'payment-key');
    expect(screen.getByText('Ersetzt Version 2.')).toBeTruthy();
    await user.type(value(), VALUE);
    await user.click(button('Ersetzen'));
    await outcome('set');
    expect(document.querySelector('[data-outcome]')?.textContent).not.toContain('Merk dir die Version');
    await waitFor(async () => expect((await rows()).at(-1)).toContain('Version 3'));
    await user.selectOptions(screen.getByLabelText('Name des Secrets'), 'mail-key');
    await user.type(value(), VALUE);
    await user.click(button('Setzen'));
    await outcome('set');
    expect(bodies.map((b) => [b['name'], b['version']])).toEqual([['payment-key', 2], ['mail-key', 0]]);
    expect(document.documentElement.outerHTML).not.toContain(VALUE);
  });

  test('a value that is gone is set in place of its version', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched({ list: () => json(200, { items: [entry(4)] }), set: () => json(200, { version: 5 }) });
    open(wrap);
    await pick(user);
    await rows();
    await user.type(value(), VALUE); // the only secret is chosen by itself
    await user.click(button('Setzen'));
    await outcome('set');
    expect(bodies.map((b) => b['version'])).toEqual([4]);
  });

  test('somebody was faster while the value was typed: not overwritten, then the version of now is offered', async () => {
    const user = userEvent.setup();
    let now = entry(2, '2026-01-19T12:05:00Z');
    const { wrap, bodies } = watched({ list: () => json(200, { items: [now] }), set: (n) => (n === 1 ? refusal(409, 'conflict') : json(200, { version: 4 })) });
    const { runtime } = open(wrap);
    await pick(user);
    await rows();
    await user.type(value(), VALUE);
    now = entry(3, '2026-02-20T12:00:00Z');
    act(() => runtime.cache.invalidate('/api/v1/secrets', true));
    await waitFor(async () => expect((await rows())[0]).toContain('Version 3'));
    // The list moved on by itself; the send still names what was there when the value was typed.
    await user.click(button('Ersetzen'));
    await outcome('taken');
    expect(bodies.map((b) => b['version'])).toEqual([2]);
    expect(await screen.findByText('Jetzt gesetzt ist Version 3, seit 20.2.2026. Gib den Wert noch einmal ein, dann ersetzt er diese.')).toBeTruthy();
    expect(screen.queryByLabelText('Version, die ersetzt wird')).toBeNull();
    await user.type(value(), VALUE);
    await user.click(button('Trotzdem ersetzen'));
    await outcome('set');
    expect(bodies.map((b) => b['version'])).toEqual([2, 3]);
  });

  test('refused, and the list cannot be read again: somebody names the version', async () => {
    const user = userEvent.setup();
    const { wrap, bodies } = watched({
      list: (n) => (n === 1 ? json(200, { items: [entry(2, '2026-01-19T12:05:00Z')] }) : refusal(403, 'forbidden')),
      set: () => refusal(409, 'conflict'),
    });
    open(wrap);
    await pick(user);
    await rows();
    await user.type(value(), VALUE);
    await user.click(button('Ersetzen'));
    await outcome('taken');
    await user.type(value(), VALUE);
    await user.type(await screen.findByLabelText('Version, die ersetzt wird'), '7');
    await user.click(button('Trotzdem ersetzen'));
    await waitFor(() => expect(bodies.map((b) => b['version'])).toEqual([2, 7]));
  });

  test('an app that asks for none gets no form', async () => {
    const user = userEvent.setup();
    open(watched({ list: () => json(200, { items: [] }) }).wrap);
    await pick(user);
    expect(await screen.findByText('Diese App fragt in dieser Umgebung nach keinem Secret.')).toBeTruthy();
    expect(screen.queryByLabelText('Neuer Wert')).toBeNull();
  });
});

describe('who sees it, and where it is missing', () => {
  test('somebody who may not set sees the rows and has no button', async () => {
    const user = userEvent.setup();
    open(watched().wrap, ['secrets.set']);
    await pick(user);
    expect(await rows()).toHaveLength(2);
    expect(screen.getByText('Setzen können Owner und Admins.')).toBeTruthy();
    const section = screen.getByRole('region', { name: 'Secrets dieser App' });
    expect(within(section).queryAllByRole('button')).toEqual([]);
    expect(screen.queryByLabelText('Neuer Wert')).toBeNull();
    expect(await a11yViolations()).toEqual([]);
  });

  test('a platform without the op is not asked, says so, and a value can still be set', async () => {
    const user = userEvent.setup();
    const { wrap, asked, bodies } = watched();
    open(wrap, ['secrets.list']);
    await pick(user);
    expect(screen.getByText('Diese Plattform zeigt noch nicht, welche Secrets gesetzt sind. Zum Setzen gibst du den Namen selbst ein.')).toBeTruthy();
    await user.type(screen.getByLabelText('Name des Secrets'), 'mail-key');
    await user.type(value(), VALUE);
    await user.click(button('Setzen'));
    await outcome('set');
    expect([asked.length, bodies.length]).toEqual([0, 1]);
  });

  test.each<[number, string, string]>([
    [501, 'unavailable', 'Gerade ist nicht zu sehen, welche Secrets gesetzt sind.'],
    [403, 'forbidden', 'Gerade ist nicht zu sehen, welche Secrets gesetzt sind.'],
    [404, 'not-found', 'Welche Secrets die App hier braucht, ist nicht bekannt'],
  ])('a list that is refused with %d leaves the form with a name to type', async (status, code, said) => {
    const user = userEvent.setup();
    open(watched({ list: () => refusal(status, code) }).wrap);
    await pick(user);
    expect(await screen.findByText((text) => text.startsWith(said), {}, { timeout: 8_000 })).toBeTruthy();
    expect(screen.getByLabelText('Name des Secrets').tagName).toBe('INPUT');
    expect(value()).toBeTruthy();
    expect(document.documentElement.outerHTML).not.toContain('upstream text');
  }, 10_000);
});
