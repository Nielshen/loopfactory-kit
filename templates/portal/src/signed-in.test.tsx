import { describe, expect, mock, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import type { SessionInfo } from '@/login/contract';
import { consoleSession, SignedInConsole } from '@/signed-in';

const ANNA: Extract<SessionInfo, { signedIn: true }> = {
  signedIn: true,
  subject: 'u-anna',
  name: 'Anna Beispiel',
  loginName: 'anna@example.test',
  organization: { id: 'org-1', name: 'Beispiel GmbH' },
  roles: ['developer', 'unknown'],
  expiresAt: '2026-12-15T20:00:00.000Z',
};

describe('signed-in console', () => {
  test('without a session the browser goes to sign in and comes back to the same place', async () => {
    window.location.hash = '#/projekte';
    const go = mock((_url: string) => undefined);
    render(<SignedInConsole load={async () => ({ signedIn: false })} go={go} />);
    await screen.findByText('Anmeldung wird geprüft …');
    await Promise.resolve();
    expect(go).toHaveBeenCalledWith(`/auth/signin?returnTo=${encodeURIComponent('/#/projekte')}`);
  });

  test('with a session the account menu shows the signed-in person', async () => {
    window.location.hash = '#/chat';
    render(<SignedInConsole load={async () => ANNA} go={() => undefined} />);
    expect(await screen.findByRole('button', { name: 'Konto: Anna Beispiel' })).toBeDefined();
  });

  test('Zitadel role keys become console roles; unknown ones give nothing, no roles give Lesen', () => {
    expect(consoleSession(ANNA)).toMatchObject({ roles: ['entwickler'], platformAdmin: false, user: { initials: 'AB', kind: 'human' } });
    expect(consoleSession({ ...ANNA, roles: [] }).roles).toEqual(['lesen']);
  });
});
