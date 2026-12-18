import type { Role, Session } from '@/api/gen';

/**
 * The roles in plain words, as the account menu shows them. What a role may
 * see and do comes from the session (`features`, `permissions`), which the
 * component reads from the platform; this file only names the roles.
 */
export const ROLES: Readonly<Record<Role, { label: string; says: string }>> = {
  owner: { label: 'Owner', says: 'Alles, auch Abo, Rechnungen und wer Owner ist.' },
  admin: { label: 'Admin', says: 'Alles außer Abo: Team, Kosten, Secrets, Ausrollen.' },
  entwickler: { label: 'Entwickler', says: 'Bauen und ausrollen, Secrets ansehen. Keine Kosten, kein Team.' },
  lesen: { label: 'Lesen', says: 'Alles ansehen und im Chat mitlesen; nichts ändern. Keine Secrets, keine Kosten.' },
  'platform-admin': { label: 'Plattform-Admin', says: 'Betreibt die Plattform und sieht sie ganz.' },
};

/** Roles from most to least rights, the order every list uses. */
export const ROLE_ORDER: readonly Role[] = ['owner', 'admin', 'entwickler', 'lesen', 'platform-admin'];

/** "Owner · Plattform-Admin": the session's roles in one line. */
export function roleLine(session: Pick<Session, 'roles'>): string {
  // The guards drop roles this build does not know; none at all reads "ohne Rolle".
  const line = ROLE_ORDER.filter((r) => session.roles.includes(r))
    .map((r) => ROLES[r].label)
    .join(' · ');
  return line === '' ? 'ohne Rolle' : line;
}
