import { describe, expect, test } from 'bun:test';
import { render as plain, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { a11yViolations } from '../../../test/render';
import { NoticeLine } from './notice';

/** In a landmark, as on a screen. */
const render = (ui: ReactElement) => plain(<main>{ui}</main>);

describe('NoticeLine', () => {
  test('links only an https status page: a link that could run code is left out', () => {
    render(
      <NoticeLine
        notices={[
          { id: 'n1', kind: 'incident', text: 'A', href: 'javascript:alert(1)' },
          { id: 'n2', kind: 'incident', text: 'B', href: 'data:text/html,x' },
          { id: 'n3', kind: 'incident', text: 'C', href: 'nicht eine URL' },
        ]}
      />,
    );
    expect(screen.queryByRole('link')).toBeNull();
  });

  test('nothing without a notice', () => {
    const { container } = render(<NoticeLine notices={[]} />);
    expect(container.innerHTML).toBe('<main></main>');
  });

  test('a maintenance and an incident, each with its kind as a word, not colour alone', async () => {
    render(
      <NoticeLine
        notices={[
          { id: 'n1', kind: 'maintenance', text: 'Heute 22:00 bis 22:30 Uhr' },
          { id: 'n2', kind: 'incident', text: 'Deploys verzögert', href: 'https://status.example.test' },
        ]}
      />,
    );
    const items = within(screen.getByRole('list', { name: 'Hinweise der Plattform' })).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['WartungHeute 22:00 bis 22:30 Uhr', 'StörungDeploys verzögertStatus ↗']);
    expect(screen.getByRole('link', { name: 'Status ↗' }).getAttribute('rel')).toBe('noreferrer');
    expect(await a11yViolations()).toEqual([]);
  });
});
