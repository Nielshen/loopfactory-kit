import { describe, expect, test } from 'bun:test';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { a11yViolations, renderConsole } from '../../test/render';

describe('Home', () => {
  test('lists what waits on me as cards and who else has the ball as rows', async () => {
    renderConsole('#/');
    expect(await screen.findByRole('heading', { name: /Rückgabefrist 30 Tage ist fertig/ })).toBeTruthy();
    expect(screen.getAllByRole('article')).toHaveLength(4);

    const rows = within(screen.getByRole('list', { name: 'Bei anderen' }));
    expect(await rows.findAllByRole('listitem')).toHaveLength(4);
    expect(rows.getByText('Versandkosten nach PLZ staffeln')).toBeTruthy();
    // The holder chip says who has the ball, and an agent's chip says so.
    expect(screen.getByTitle('Agent dev-agent hat den Ball').textContent).toContain('baut');
    expect(screen.getByTitle('Mensch Jonas Falk hat den Ball').textContent).toContain('Review');
  });

  test('shows the digest, the agents and the ask box', async () => {
    renderConsole('#/');
    const digest = await screen.findByRole('region', { name: 'Digest' });
    expect(await within(digest).findByText('Backups 6/6')).toBeTruthy();
    expect(await screen.findByText('protokoll-agent')).toBeTruthy();
    expect(screen.getByPlaceholderText('Frag den Agenten')).toBeTruthy();
  });

  test('✓ Erledigt removes a card, and Rückgängig brings it back', async () => {
    const user = userEvent.setup();
    renderConsole('#/');
    const card = (await screen.findByRole('heading', { name: /Rückgabefrist/ })).closest('article') as HTMLElement;
    await user.click(within(card).getByRole('button', { name: '✓ Erledigt' }));
    expect((await screen.findByRole('status')).textContent).toContain('Erledigt: Rückgabefrist 30 Tage ist fertig');
    await waitFor(() => expect(screen.queryByRole('heading', { name: /Rückgabefrist/ })).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Rückgängig' }));
    expect(await screen.findByRole('heading', { name: /Rückgabefrist/ })).toBeTruthy();
  });

  test('every card offers → Issue and Ignorieren', async () => {
    renderConsole('#/');
    await screen.findAllByRole('article');
    expect(screen.getAllByRole('button', { name: '→ Issue' })).toHaveLength(4);
    expect(screen.getAllByRole('button', { name: 'Ignorieren' })).toHaveLength(4);
  });

  test('a row opens the reading pane, which offers to ask the agent', async () => {
    const user = userEvent.setup();
    renderConsole('#/');
    await user.click(await screen.findByRole('button', { name: /ADR 0012/ }));
    const pane = screen.getByRole('region', { name: 'ADR 0012: Lagerbestand als Ereignisse' });
    expect(within(pane).getByText(/Jonas prüft/)).toBeTruthy();
    expect(within(pane).getByRole('link', { name: 'Frag den Agenten' })).toBeTruthy();
    await user.click(within(pane).getByRole('button', { name: 'Lesebereich schließen' }));
    expect(screen.queryByRole('region', { name: /ADR 0012/ })).toBeNull();
  });

  test('the app filter narrows both lists', async () => {
    renderConsole('#/?app=lager');
    expect(await screen.findByRole('heading', { name: /Anruf in #lager-sync/ })).toBeTruthy();
    await screen.findByText('ADR 0012: Lagerbestand als Ereignisse');
    expect(screen.queryByText('Versandkosten nach PLZ staffeln')).toBeNull();
    expect(screen.getAllByRole('article')).toHaveLength(1);
  });

  test('has no axe violations', async () => {
    renderConsole('#/');
    await screen.findAllByRole('article');
    await screen.findByText('protokoll-agent');
    expect(await a11yViolations()).toEqual([]);
  });
});
