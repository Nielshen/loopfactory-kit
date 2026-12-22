import { describe, expect, test } from 'bun:test';
import { render, screen, within } from '@testing-library/react';
import type { Environment, Health } from '@/api/gen';
import { a11yViolations, renderInRuntime } from '../../test/render';
import { EnvTile, envAnchor, HealthMark, shortVersion, stageName } from './env-tile';

const NOW = Date.parse('2026-03-02T09:00:00Z');
const SHA = '85b0f53fb13804d2778f3f8c09cbb7e88374fafa';
const DIGEST = 'sha256:0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e';

function env(overrides: Partial<Environment> = {}): Environment {
  return {
    name: 'prod',
    kind: 'prod',
    health: 'ok',
    status: { ready: true },
    version: { digest: DIGEST, commit: SHA, title: 'Teillieferungen', ref: 'v1.4.0' },
    deployedAt: '2026-03-02T08:00:00Z',
    behindDev: 3,
    url: 'https://mara.example.com',
    ...overrides,
  };
}

describe('HealthMark', () => {
  test('every health has an icon of its own and a word, never colour alone', () => {
    const healths: Health[] = ['ok', 'warn', 'bad', 'off', 'unknown'];
    render(
      <ul>
        {healths.map((h) => (
          <li key={h}>
            <HealthMark health={h} />
          </li>
        ))}
      </ul>,
    );
    const marks = screen.getAllByRole('listitem').map((li) => li.firstElementChild as HTMLElement);
    expect(marks.map((m) => m.textContent)).toEqual(['gesund', 'auffällig', 'gestört', 'aus', 'unbekannt']);
    const shapes = marks.map((m) => m.querySelector('svg path')?.getAttribute('d'));
    expect(shapes.every((d) => d !== undefined && d !== null)).toBe(true);
    expect(new Set(shapes).size).toBe(healths.length);
  });

  test('an app at rest has a word and an icon of its own, in the colour of its health', () => {
    render(
      <ul>
        <li>
          <HealthMark health="ok" />
        </li>
        <li>
          <HealthMark health="ok" rest="asleep" />
        </li>
        <li>
          <HealthMark health="unknown" rest="waking" />
        </li>
      </ul>,
    );
    const marks = screen.getAllByRole('listitem').map((li) => li.firstElementChild as HTMLElement);
    expect(marks.map((m) => m.textContent)).toEqual(['gesund', 'schläft', 'wacht auf']);
    expect(new Set(marks.map((m) => m.querySelector('svg path')?.getAttribute('d'))).size).toBe(3);
    expect(marks[1]?.className).toBe(marks[0]?.className ?? '');
  });
});

describe('EnvTile', () => {
  test('shows what runs: stage, health in words, age, title, commit and digest to copy, ref, distance to dev', async () => {
    renderInRuntime(
      <main>
        <EnvTile env={env()} now={NOW} />
      </main>,
    );
    const tile = screen.getByRole('article', { name: 'prod: Teillieferungen' });
    expect(tile.id).toBe(envAnchor('prod'));
    const t = within(tile);
    expect(t.getByText('gesund')).toBeTruthy();
    expect(t.getByText('vor 1 Std.')).toBeTruthy();
    expect(t.getByRole('button', { name: 'Commit 85b0f53 kopieren' })).toBeTruthy();
    expect(t.getByRole('button', { name: 'Digest sha256:0d9e8f7a6b5c kopieren' })).toBeTruthy();
    expect(t.getByText('v1.4.0')).toBeTruthy();
    expect(t.getByText('3 Commits hinter dev')).toBeTruthy();
    expect(t.getByRole('link', { name: 'mara.example.com ↗' }).getAttribute('href')).toBe('https://mara.example.com');
    expect(await a11yViolations()).toEqual([]);
  });

  test('a workload that is not ready says so with its reason', () => {
    renderInRuntime(<EnvTile env={env({ status: { ready: false, reason: 'image-pull' } })} now={NOW} />);
    const mark = screen.getByText('nicht bereit: image-pull');
    expect(mark.getAttribute('data-health')).toBe('warn');
  });

  test('an app that sleeps is healthy, says so, and says how it wakes', async () => {
    renderInRuntime(
      <main>
        <EnvTile env={env({ status: { ready: true, reason: 'asleep' } })} now={NOW} />
      </main>,
    );
    expect(screen.getByText('schläft').getAttribute('data-health')).toBe('ok');
    expect(screen.getByText('Startet beim nächsten Aufruf von selbst.')).toBeTruthy();
    expect(screen.queryByText('gesund')).toBeNull();
    expect(await a11yViolations()).toEqual([]);
  });

  test('waking, switched off and failing each say something else, none of them that it sleeps', () => {
    const mark = (overrides: Partial<Environment>) => {
      const { container, unmount } = renderInRuntime(<EnvTile env={env(overrides)} now={NOW} />);
      const found = container.querySelector('[data-health]');
      const said = [found?.textContent, found?.getAttribute('data-health')];
      expect(screen.queryByText(/Startet beim/)).toBeNull();
      unmount();
      return said;
    };
    expect(mark({ health: 'unknown', status: { ready: false, reason: 'waking' } })).toEqual(['wacht auf', 'unknown']);
    expect(mark({ health: 'off', status: { ready: false, reason: 'stopped' } })).toEqual(['aus', 'off']);
    expect(mark({ health: 'bad', status: { ready: false, reason: 'failed' } })).toEqual(['nicht bereit: failed', 'bad']);
    expect(mark({ health: 'unknown', status: { ready: false, reason: 'unknown' } })).toEqual(['Zustand gerade nicht bekannt', 'unknown']);
    expect(mark({ health: 'warn', status: { ready: true, reason: 'asleep' } })).toEqual(['auffällig', 'warn']);
  });

  test('a static website has the same tile: release, address, no image and no replicas', async () => {
    const { version: _, ...rest } = env({ url: 'https://website.example.com' });
    const site: Environment = { ...rest, site: { commit: SHA, title: 'Neue Startseite', ref: 'v7' } };
    renderInRuntime(
      <main>
        <EnvTile env={site} now={NOW} />
      </main>,
    );
    const tile = within(screen.getByRole('article', { name: 'prod: Neue Startseite' }));
    expect(tile.getByText('gesund')).toBeTruthy();
    expect(tile.getByRole('button', { name: 'Commit 85b0f53 kopieren' })).toBeTruthy();
    expect(tile.queryByRole('button', { name: /^Digest/ })).toBeNull();
    expect(tile.getByText('statische Website')).toBeTruthy();
    expect(tile.getByText('v7')).toBeTruthy();
    expect(tile.getByRole('link', { name: 'website.example.com ↗' })).toBeTruthy();
    expect(shortVersion(site)).toBe('85b0f53');
    expect(await a11yViolations()).toEqual([]);
  });

  test('dev is "auf Stand"; one commit is singular; a sandbox is named by itself and shows when it ends', () => {
    const { unmount } = renderInRuntime(<EnvTile env={env({ name: 'dev', kind: 'dev', behindDev: 0 })} now={NOW} />);
    expect(screen.getByText('auf Stand')).toBeTruthy();
    unmount();
    renderInRuntime(<EnvTile env={env({ name: 'pr-141', kind: 'sandbox', behindDev: 1, expiresAt: '2026-03-02T09:30:00Z' })} now={NOW} />);
    const tile = screen.getByRole('article', { name: 'pr-141: Teillieferungen' });
    expect(within(tile).getByText('1 Commit hinter dev')).toBeTruthy();
    expect(within(tile).getByText('endet in 30 Min.')).toBeTruthy();
  });

  test('a distance to dev the source does not know is not shown, never as "auf Stand"', () => {
    const { unmount } = renderInRuntime(<EnvTile env={env({ behindDev: undefined as never })} now={NOW} />);
    expect(screen.queryByText('auf Stand')).toBeNull();
    expect(screen.queryByText(/hinter dev/)).toBeNull();
    unmount();
    renderInRuntime(<EnvTile env={env({ name: 'pr-1', kind: 'sandbox', behindDev: undefined as never })} now={NOW} />);
    expect(screen.queryByText(/hinter dev/)).toBeNull();
  });

  test('an image without a commit shows its digest only', () => {
    renderInRuntime(<EnvTile env={env({ version: { digest: DIGEST } })} now={NOW} />);
    expect(screen.queryByRole('button', { name: /^Commit/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^Digest/ })).toBeTruthy();
    expect(shortVersion(env({ version: { digest: DIGEST } }))).toBe('sha256:0d9e8f7a6b5c');
    expect(shortVersion(env())).toBe('85b0f53');
    expect(shortVersion(env({ version: undefined as never }))).toBe('–');
  });

  test('names a sandbox by its name, dev and prod by their stage', () => {
    expect(stageName({ kind: 'sandbox', name: 'pr-141' })).toBe('pr-141');
    expect(stageName({ kind: 'prod', name: 'production' })).toBe('prod');
  });
});
