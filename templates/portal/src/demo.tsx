import { useMemo, useState } from 'react';
import type { DemoAccounts } from '@/components/account';
import { Console } from '@/console';
import { createMockSource, MOCK_USERS, mockSession, type MockUser } from '@/data/mock';
import { SourceProvider } from '@/data/source';
import { roleLine } from '@/lib/roles';

export function isMockUser(value: string | null | undefined): value is MockUser {
  return MOCK_USERS.some((u) => u === value);
}

/**
 * The console on the mock source, with the sample accounts in the account
 * menu so each role can be seen. Switching makes a fresh source, as a new
 * sign-in would.
 */
export function MockConsole({ user: initial = 'mara' }: { user?: MockUser }) {
  const [user, setUser] = useState<MockUser>(initial);
  const source = useMemo(() => createMockSource({ user }), [user]);
  const demo: DemoAccounts = {
    current: user,
    options: MOCK_USERS.map((id) => {
      const session = mockSession(id);
      return { id, name: session.user.name, roles: roleLine(session) };
    }),
    switchTo: (id) => {
      if (isMockUser(id)) setUser(id);
    },
  };
  return (
    <SourceProvider key={user} source={source}>
      <Console demo={demo} />
    </SourceProvider>
  );
}
