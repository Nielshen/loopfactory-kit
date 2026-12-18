import { describe, expect, test } from 'bun:test';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { navigate } from '@/router';
import { a11yViolations, failing, renderConsole, withFeatures } from '../../../test/render';
import { alertAnchor, monitoringHref } from './project';

const tabs = () => within(screen.getByRole('navigation', { name: 'Projekt' })).getAllByRole('link');

describe('A project', () => {
  test('has the tabs its features give it, the same for an app and for the platform', async () => {
    renderConsole('/projekte/mara-b2b');
    await screen.findByRole('heading', { name: 'Mara B2B', level: 1 });
    expect(tabs().map((t) => t.textContent)).toEqual(['Überblick', 'Monitoring']);
    act(() => navigate('/projekte/plattform'));
    await screen.findByRole('heading', { name: 'Loopfactory-Plattform', level: 1 });
    expect(tabs().map((t) => t.textContent)).toEqual(['Überblick', 'Monitoring']);
  });

  test('its header says its health with an icon and a word', async () => {
    renderConsole('/projekte/shop');
    const title = await screen.findByRole('heading', { name: 'Shop', level: 1 });
    const health = within(title.parentElement as HTMLElement).getByText('gestört');
    expect(health.querySelector('svg')).toBeTruthy();
  });

  test('a tab whose feature is off is neither a tab nor a route', async () => {
    renderConsole('/projekte/shop/monitoring', { overrides: withFeatures(['chat', 'offen', 'projects']) });
    expect(await screen.findByRole('heading', { name: 'Nicht gefunden', level: 1 })).toBeTruthy();
    act(() => navigate('/projekte/shop'));
    await screen.findByRole('heading', { name: 'Shop', level: 1 });
    expect(tabs().map((t) => t.textContent)).toEqual(['Überblick']);
  });

  test('tabs that wait for their capability are not routes', async () => {
    renderConsole('/projekte/shop/sicherheit');
    expect(await screen.findByRole('heading', { name: 'Nicht gefunden', level: 1 })).toBeTruthy();
  });

  test('deep links open project › tab', async () => {
    renderConsole('/projekte/mara-b2b/monitoring');
    expect(await screen.findByRole('list', { name: 'Kennzahlen' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Monitoring' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Überblick' }).getAttribute('href')).toBe('/projekte/mara-b2b');
  });

  test('an unknown project says so', async () => {
    renderConsole('/projekte/nirgends');
    expect(await screen.findByRole('heading', { name: 'Projekt nicht gefunden', level: 1 })).toBeTruthy();
  });

  test('a project that fails to load says so and loads again on Erneut versuchen', async () => {
    const user = userEvent.setup();
    const project = failing('/api/v1/projects/shop', 504, 'timeout');
    renderConsole('/projekte/shop', { wrap: project.wrap });
    expect(await screen.findByRole('heading', { name: 'Das Projekt konnte nicht geladen werden', level: 2 })).toBeTruthy();
    expect(screen.getByText('Das dauert zu lange · bitte erneut versuchen.')).toBeTruthy();
    expect(await a11yViolations()).toEqual([]);
    project.heal();
    await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(await screen.findByRole('heading', { name: 'Shop', level: 1 })).toBeTruthy();
  });

  test('a project the role may not see says so', async () => {
    const project = failing('/api/v1/projects/shop', 403, 'forbidden');
    renderConsole('/projekte/shop', { wrap: project.wrap });
    expect(await screen.findByRole('heading', { name: 'Kein Zugriff auf dieses Projekt', level: 2 })).toBeTruthy();
  });

  test('a monitoring link carries the environment, a range other than 1 h, and the anchor', () => {
    expect(monitoringHref('shop', { env: 'prod' }, alertAnchor('fx-da-1'))).toBe('/projekte/shop/monitoring?env=prod#alert-fx-da-1');
    expect(monitoringHref('shop', { env: 'dev', range: '24h' })).toBe('/projekte/shop/monitoring?env=dev&range=24h');
    expect(monitoringHref('shop', { range: '1h' })).toBe('/projekte/shop/monitoring');
  });
});
