import { describe, expect, mock, test } from 'bun:test';
import { render as plain, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { a11yViolations, errorOf } from '../../../test/render';
import { ErrorState } from './error';

/** In a landmark, as on a screen. */
const render = (ui: ReactElement) => plain(<main>{ui}</main>);

describe('ErrorState', () => {
  test('says what failed in the words of its code, what still works, and retries', async () => {
    const user = userEvent.setup();
    const retry = mock(() => {});
    render(<ErrorState what="Offen" error={{ ...errorOf('unavailable'), message: 'upstream: connection refused' }} works="Die Kanäle funktionieren weiter." onRetry={retry} />);
    expect(screen.getByRole('heading', { name: 'Offen konnte nicht geladen werden', level: 2 })).toBeTruthy();
    expect(screen.getByText('Gerade nicht erreichbar · bitte später erneut versuchen.')).toBeTruthy();
    expect(screen.getByText('Die Kanäle funktionieren weiter.')).toBeTruthy();
    // Never the upstream's text.
    expect(screen.queryByText(/connection refused/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(await a11yViolations()).toEqual([]);
  });

  test('offers the request id to copy when the component answered', async () => {
    const user = userEvent.setup();
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
    try {
      render(<ErrorState what="Die Kanäle" error={errorOf('internal', 'req-4711')} onRetry={() => {}} />);
      expect(screen.getByText('req-4711')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Kopieren' }));
      expect(copied).toEqual(['req-4711']);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Kopiert' })).toBeTruthy());
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  test('without an answer there is no id to copy', () => {
    render(<ErrorState what="Offen" error={errorOf('network')} onRetry={() => {}} compact />);
    expect(screen.queryByText('Anfrage-ID')).toBeNull();
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByText('Keine Verbindung · versuche es wieder.')).toBeTruthy();
  });
});
