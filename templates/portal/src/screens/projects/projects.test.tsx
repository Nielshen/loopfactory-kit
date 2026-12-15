import { describe, expect, test } from 'bun:test';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { a11yViolations, renderConsole } from '../../../test/render';
import { createMockSource } from '@/data/mock';
import { SourceProvider } from '@/data/source';
import { byStage } from '@/lib/stages';
import { Environments } from './overview';

const TAB_LABELS = ['Überblick', 'Monitoring', 'Sicherheit', 'Docs', 'Architektur'];
const tabs = () => within(screen.getByRole('navigation', { name: 'Projekt' })).getAllByRole('link');

describe('Projekte', () => {
  test('the platform is pinned on top, then the apps', async () => {
    renderConsole('#/projekte');
    const groups = await screen.findAllByRole('region');
    expect(groups.map((g) => within(g).getAllByRole('heading')[0]?.textContent)).toEqual(['Plattform', 'Apps · 3']);
    expect(within(groups[0] as HTMLElement).getByRole('heading', { name: 'Loopfactory-Plattform' })).toBeTruthy();
    const mara = within(groups[1] as HTMLElement)
      .getByRole('heading', { name: 'Mara B2B' })
      .closest('article') as HTMLElement;
    expect(within(mara).getByText('7c2e9aa')).toBeTruthy();
    expect(within(mara).getByText('3 hinter dev')).toBeTruthy();
    expect(within(mara).getByRole('link', { name: /# mara-b2b/ }).getAttribute('href')).toBe('#/chat/mara-b2b');
    expect(within(screen.getByRole('heading', { name: 'Shop' }).closest('article') as HTMLElement).getByText('Störung')).toBeTruthy();
  });

  test('has no axe violations', async () => {
    renderConsole('#/projekte');
    await screen.findAllByRole('article');
    expect(await a11yViolations()).toEqual([]);
  });
});

describe('A project', () => {
  test('has the same five tabs for an app and for the platform', async () => {
    renderConsole('#/projekte/mara-b2b');
    await screen.findByRole('heading', { name: 'Mara B2B', level: 1 });
    expect(tabs().map((t) => t.textContent)).toEqual(TAB_LABELS);
    window.location.hash = '#/projekte/plattform';
    await screen.findByRole('heading', { name: 'Loopfactory-Plattform', level: 1 });
    expect(tabs().map((t) => t.textContent)).toEqual(TAB_LABELS);
  });

  test('deep links open project › tab', async () => {
    renderConsole('#/projekte/mara-b2b/sicherheit');
    expect(await screen.findByRole('heading', { name: 'Secrets' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sicherheit' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Monitoring' }).getAttribute('href')).toBe('#/projekte/mara-b2b/monitoring');
  });

  test('environments run left to right: sandboxes, dev, prod, even when the source sends prod first', async () => {
    renderConsole('#/projekte/mara-b2b');
    const list = await screen.findByRole('list', { name: 'Umgebungen von links nach rechts' });
    const tiles = within(list)
      .getAllByRole('article')
      .map((a) => a.getAttribute('aria-label')?.split(':')[0]);
    expect(tiles).toEqual(['Sandbox', 'Sandbox', 'dev', 'prod']);
    const prod = within(list).getByRole('article', { name: /^prod:/ });
    expect(within(prod).getByText(/4b11f07/)).toBeTruthy();
    expect(within(prod).getByText('3 Commits hinter dev')).toBeTruthy();
  });

  test('the platform’s clusters show dev left of prod', async () => {
    const source = createMockSource();
    const platform = await source.project('plattform');
    if (platform === undefined) throw new Error('mock has the platform');
    expect(platform.environments.map((e) => e.kind)).toEqual(['prod', 'dev']);
    render(
      <SourceProvider source={source}>
        <Environments project={platform} />
      </SourceProvider>,
    );
    const names = screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'));
    expect(names).toEqual(['dev: Cluster dev', 'prod: Cluster prod']);
    expect(byStage([{ kind: 'prod' }, { kind: 'sandbox' }, { kind: 'dev' }]).map((e) => e.kind)).toEqual(['sandbox', 'dev', 'prod']);
  });

  test('Überblick has the Sicherheit tile linking to the tab', async () => {
    renderConsole('#/projekte/mara-b2b');
    const tile = await screen.findByRole('region', { name: 'Sicherheit' });
    expect(within(tile).getByText('1 kritisch')).toBeTruthy();
    expect(within(tile).getByRole('link', { name: 'Zum Tab Sicherheit' }).getAttribute('href')).toBe('#/projekte/mara-b2b/sicherheit');
  });

  test('the version picker switches the Fassung and back to main', async () => {
    const user = userEvent.setup();
    renderConsole('#/projekte/mara-b2b');
    await user.click(await screen.findByRole('button', { name: /Fassung:\s*main/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: /feat\/sammelrechnung/ }));
    expect(window.location.hash).toBe('#/projekte/mara-b2b?fassung=feat%2Fsammelrechnung');
    const banner = await screen.findByRole('status');
    expect(banner.textContent).toContain('6 Commits vor main');
    expect(screen.getByRole('link', { name: 'Docs' }).getAttribute('href')).toBe('#/projekte/mara-b2b/docs?fassung=feat%2Fsammelrechnung');
    await user.click(within(banner).getByRole('link', { name: 'Zu main' }));
    expect(await screen.findByRole('button', { name: /Fassung:\s*main/ })).toBeTruthy();
  });

  test('Sicherheit shows secrets as metadata only; the platform’s tab covers every project with a filter', async () => {
    const user = userEvent.setup();
    renderConsole('#/projekte/plattform/sicherheit');
    const secrets = await screen.findByRole('region', { name: 'Secrets' });
    expect(within(secrets).getByText('nur Metadaten, nie Werte')).toBeTruthy();
    expect(within(secrets).getAllByRole('row')).toHaveLength(7);
    expect(within(secrets).queryByRole('columnheader', { name: /Wert/ })).toBeNull();
    const findings = within(screen.getByRole('list', { name: 'Funde' }));
    expect(findings.getAllByRole('listitem')).toHaveLength(3);
    await user.click(within(screen.getByRole('group', { name: 'Projekt filtern' })).getByRole('button', { name: 'Shop' }));
    expect(within(screen.getByRole('list', { name: 'Funde' })).getAllByRole('listitem')).toHaveLength(2);
    expect(within(screen.getByRole('region', { name: 'Secrets' })).getAllByRole('row')).toHaveLength(2);
    for (const name of ['Richtlinien', 'Zugriff', 'Audit-Log']) expect(screen.getByRole('region', { name })).toBeTruthy();
  });

  test('the secrets table runs dev before prod too, like the tiles', async () => {
    renderConsole('#/projekte/plattform/sicherheit');
    const secrets = await screen.findByRole('region', { name: 'Secrets' });
    const envs = within(secrets)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[0]?.textContent);
    expect(envs).toEqual(['dev', 'prod', 'prod', 'prod', 'alle', 'alle']);
  });

  test('Monitoring lists runtime alerts that link into the chat', async () => {
    renderConsole('#/projekte/mara-b2b/monitoring');
    const alerts = await screen.findByRole('region', { name: 'Alarme' });
    expect(within(alerts).getByText('Freigabe-Mails verzögert · p95 4 min')).toBeTruthy();
    expect(within(alerts).getByRole('link', { name: /Freigabe-Mails verzögert.*im Chat/ }).getAttribute('href')).toBe('#/chat/mara-b2b?m=m-mail');
  });

  test('Docs carry margin comments and tracked changes, each with Im Chat ↗', async () => {
    const user = userEvent.setup();
    renderConsole('#/projekte/mara-b2b/docs');
    const margin = await screen.findByRole('complementary', { name: 'Kommentare am Rand' });
    expect(within(margin).getAllByRole('link', { name: /im Chat/ })).toHaveLength(3);
    expect(screen.getByText('per Push und E-Mail', { selector: 'ins' })).toBeTruthy();
    await user.click(within(margin).getByRole('button', { name: 'Annehmen' }));
    expect(await within(margin).findByText('✓ Angenommen')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('per E-Mail', { selector: 'del' })).toBeNull());
  });

  test('Docs list documents, ADRs, RFCs, presentations and videos with filter chips and visibility', async () => {
    const user = userEvent.setup();
    renderConsole('#/projekte/mara-b2b/docs');
    const list = await screen.findByRole('list', { name: 'Docs' });
    const chips = within(screen.getByRole('group', { name: 'Art filtern' }));
    expect(chips.getAllByRole('button').map((b) => b.textContent)).toEqual(['Alle', 'Dokumente', 'ADRs', 'RFCs', 'Präsentationen', 'Videos']);
    const row = (name: string) => within(screen.getByRole('list', { name: 'Docs' })).getByRole('listitem', { name });
    expect(within(row('Bestellfreigabe')).getByText('Alle')).toBeTruthy();
    expect(within(row('Versand')).getByText('Geteilt mit Jonas')).toBeTruthy();
    expect(within(row('Für Großkunden')).getByText('Nur ich')).toBeTruthy();
    expect(within(row('Bestellfreigabe')).getByRole('link', { name: 'Bestellfreigabe' }).getAttribute('aria-current')).toBe('page');
    expect(within(row('Bestellfreigabe')).queryByRole('button', { name: 'Für alle freigeben' })).toBeNull();
    expect(within(row('RFC-0003 · Sammelrechnung')).getByRole('link', { name: /PR #142 offen/ })).toBeTruthy();
    expect(within(list).getAllByRole('listitem')).toHaveLength(8);
    await user.click(chips.getByRole('button', { name: 'ADRs' }));
    expect(within(screen.getByRole('list', { name: 'Docs' })).getAllByRole('listitem')).toHaveLength(2);
    await user.click(chips.getByRole('button', { name: 'Videos' }));
    const video = row('Freigabe-Flow');
    expect(within(video).getByRole('button', { name: 'Für alle freigeben' }).getAttribute('aria-describedby')).toBeTruthy();
    expect(within(video).getByText(/Manifest/)).toBeTruthy();
  });

  test('Für alle freigeben opens a pull request against the project’s repository', async () => {
    const user = userEvent.setup();
    renderConsole('#/projekte/mara-b2b/docs');
    await screen.findByRole('list', { name: 'Docs' });
    const row = () => within(screen.getByRole('list', { name: 'Docs' })).getByRole('listitem', { name: 'Für Großkunden' });
    expect(within(row()).getByText('öffnet einen PR gegen das Repo')).toBeTruthy();
    // The button shows once the session's role allows writing: wait for it.
    await user.click(await within(row()).findByRole('button', { name: 'Für alle freigeben' }));
    const pr = await within(row()).findByRole('link', { name: /PR #143 offen/ });
    expect(pr.getAttribute('href')).toBe('https://git.loop.test/mara-b2b/pulls/143');
    expect(within(row()).queryByRole('button', { name: 'Für alle freigeben' })).toBeNull();
    expect(within(row()).getByText('Nur ich')).toBeTruthy();
  });

  for (const project of ['mara-b2b', 'plattform']) {
    test(`has no axe violations on any tab of ${project}`, async () => {
      for (const tab of ['', '/monitoring', '/sicherheit', '/docs', '/architektur']) {
        const view = renderConsole(`#/projekte/${project}${tab}`);
        await screen.findByRole('navigation', { name: 'Projekt' });
        await waitFor(() => expect(screen.queryByText('Lädt …')).toBeNull());
        expect({ at: `${project}${tab}`, violations: await a11yViolations() }).toEqual({ at: `${project}${tab}`, violations: [] });
        view.unmount();
      }
    }, 20_000);
  }
});
