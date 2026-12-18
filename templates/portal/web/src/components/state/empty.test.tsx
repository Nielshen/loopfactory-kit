import { describe, expect, test } from 'bun:test';
import { render as plain, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { a11yViolations } from '../../../test/render';
import { Empty } from './empty';

/** In a landmark, as on a screen. */
const render = (ui: ReactElement) => plain(<main>{ui}</main>);

describe('Empty', () => {
  test('not yet used: what will be here and the one next step', async () => {
    render(
      <Empty kind="unused" title="Noch keine App" next={{ label: 'Erste App anlegen ↗', href: '/apps/neu' }}>
        Hier stehen die Apps deiner Organisation.
      </Empty>,
    );
    expect(screen.getByText('Noch keine App')).toBeTruthy();
    expect(screen.getByText('Hier stehen die Apps deiner Organisation.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Erste App anlegen ↗' }).getAttribute('href')).toBe('/apps/neu');
    expect(await a11yViolations()).toEqual([]);
  });

  test('all done: a calm line and what is with others, no step', () => {
    render(
      <Empty kind="done" title="Nichts offen bei dir.">
        Bei anderen: 2
      </Empty>,
    );
    expect(screen.getByText('Nichts offen bei dir.')).toBeTruthy();
    expect(screen.getByText('Bei anderen: 2')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
