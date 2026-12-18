import { describe, expect, test } from 'bun:test';
import { render as plain, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { a11yViolations } from '../../../test/render';
import { Forbidden } from './forbidden';

/** In a landmark, as on a screen. */
const render = (ui: ReactElement) => plain(<main>{ui}</main>);

describe('Forbidden', () => {
  test('says what the role may not see and who can change it', async () => {
    render(<Forbidden what="das Monitoring" />);
    expect(screen.getByRole('heading', { name: 'Kein Zugriff auf das Monitoring', level: 2 })).toBeTruthy();
    expect(screen.getByText('Deine Rolle umfasst das nicht. Ändern kann das: ein Owner deiner Organisation.')).toBeTruthy();
    expect(await a11yViolations()).toEqual([]);
  });

  test('names another who, and fits a region with its own heading', () => {
    render(<Forbidden what="#plattform" who="das Plattform-Team" compact />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByText('Kein Zugriff auf #plattform')).toBeTruthy();
    expect(screen.getByText(/Ändern kann das: das Plattform-Team\./)).toBeTruthy();
  });
});
