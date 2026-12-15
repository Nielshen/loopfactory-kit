import type { Role, Session } from '@/data/contracts';

/**
 * What the screens may show. This is convenience only: the server answers
 * with what the session may see and refuses the rest, so a changed copy of
 * this file can never widen access.
 */
export type Capability =
  /** The platform in full: its tabs, its channel, its open items. Platform admins only. */
  | 'platform.full'
  /** Kosten: this month, forecast, budget. */
  | 'costs.view'
  /** Secrets as metadata (never values). */
  | 'secrets.view'
  /** Team & Zugriff: everyone sees who has access. */
  | 'team.view'
  /** Invite, change and reduce roles. */
  | 'team.manage'
  /** Roll out, create apps. */
  | 'deploy'
  /** The audit log as an export. */
  | 'audit.export'
  /** Switched-on modules such as KI-Modelle. */
  | 'modules.manage';

/** Each role in plain words, as Team & Zugriff shows it. */
export const ROLES: Readonly<Record<Role, { label: string; says: string }>> = {
  owner: { label: 'Owner', says: 'Alles, auch Abo, Rechnungen und wer Owner ist.' },
  admin: { label: 'Admin', says: 'Alles außer Abo: Team, Kosten, Secrets, Ausrollen.' },
  entwickler: { label: 'Entwickler', says: 'Bauen und ausrollen, Secrets ansehen. Keine Kosten, kein Team.' },
  lesen: { label: 'Lesen', says: 'Alles ansehen und mitreden, nichts ändern. Keine Secrets, keine Kosten.' },
};

/** Roles from most to least rights, the order every list uses. */
export const ROLE_ORDER: readonly Role[] = ['owner', 'admin', 'entwickler', 'lesen'];

const GRANTS: Readonly<Record<Role, readonly Capability[]>> = {
  owner: ['costs.view', 'secrets.view', 'team.view', 'team.manage', 'deploy', 'audit.export', 'modules.manage'],
  admin: ['costs.view', 'secrets.view', 'team.view', 'team.manage', 'deploy', 'audit.export', 'modules.manage'],
  entwickler: ['secrets.view', 'team.view', 'deploy'],
  lesen: ['team.view'],
};

/** Whether the session's roles allow `capability`. No session, no capability. */
export function can(session: Session | undefined, capability: Capability): boolean {
  if (session === undefined) return false;
  if (capability === 'platform.full') return session.platformAdmin;
  return session.roles.some((role) => GRANTS[role].includes(capability));
}

/** "Owner · Plattform-Admin": the session's roles in one line. */
export function roleLine(session: Session): string {
  const roles = ROLE_ORDER.filter((r) => session.roles.includes(r)).map((r) => ROLES[r].label);
  return [...roles, ...(session.platformAdmin ? ['Plattform-Admin'] : [])].join(' · ');
}
