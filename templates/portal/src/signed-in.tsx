import { useEffect, useMemo, useState } from 'react';
import { Console } from '@/console';
import type { ConsoleSource, Role, Session } from '@/data/contracts';
import { createMockSource } from '@/data/mock';
import { SourceProvider } from '@/data/source';
import type { SessionInfo } from '@/login/contract';
import { fetchSession, signOut } from '@/login/http';

type Signed = Extract<SessionInfo, { signedIn: true }>;

/** Zitadel project role keys to the console's roles; an unknown key gives nothing. */
const ROLE_KEYS: Readonly<Record<string, Role>> = { owner: 'owner', admin: 'admin', entwickler: 'entwickler', developer: 'entwickler', lesen: 'lesen', read: 'lesen' };

export function consoleSession(info: Signed): Session {
  const roles = [...new Set(info.roles.map((key) => ROLE_KEYS[key]).filter((role): role is Role => role !== undefined))];
  const initials =
    info.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || '?';
  return {
    user: { id: info.subject, kind: 'human', name: info.name, initials },
    loginName: info.loginName,
    organization: info.organization,
    // No known role gives none: the console shows "ohne Rolle" and offers nothing.
    roles,
    // Only the platform's own APIs can say so; the console never decides it.
    platformAdmin: false,
    expiresAt: info.expiresAt,
  };
}

/**
 * The console behind the Zitadel sign-in: without a session the browser
 * goes to `/auth/signin` and comes back here. The person is real; the data
 * is still the mock until sources on the platform APIs exist (console T4).
 */
export function SignedInConsole({
  load = fetchSession,
  go = (url: string) => window.location.assign(url),
}: {
  load?: () => Promise<SessionInfo | undefined>;
  go?: (url: string) => void;
}) {
  const [info, setInfo] = useState<Signed | 'none' | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void load().then((found) => {
      if (!live) return;
      if (found?.signedIn === true) return setInfo(found);
      setInfo('none');
      const back = `${window.location.pathname}${window.location.hash}`;
      go(`/auth/signin?returnTo=${encodeURIComponent(back)}`);
    });
    return () => {
      live = false;
    };
  }, [load, go]);
  const source = useMemo((): ConsoleSource | undefined => {
    if (info === undefined || info === 'none') return undefined;
    const session = consoleSession(info);
    const mock = createMockSource({ user: 'mara' });
    return { ...mock, session: async () => session, me: async () => session.user };
  }, [info]);
  if (source === undefined) return <main className="p-8 text-muted-foreground">Anmeldung wird geprüft …</main>;
  return (
    <SourceProvider source={source}>
      <Console signOut={() => void signOut().then(go, () => go('/'))} />
    </SourceProvider>
  );
}
