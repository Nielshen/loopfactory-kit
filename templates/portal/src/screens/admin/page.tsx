import type { ReactNode } from 'react';
import { Icon, type IconName } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import type { NavEntry } from '@/navigation';
import { to } from '@/router';

/** A page of the console outside chat and projects: title, one line, content. */
export function Page({ title, icon, lead, aside, children }: { title: string; icon: IconName; lead?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <main className="mx-auto box-border flex w-full max-w-[1360px] flex-col gap-4 px-3 pb-14 pt-4 md:px-8 md:pt-6">
      <header className="flex flex-wrap items-center gap-2.5">
        <span aria-hidden="true" className="flex size-[34px] items-center justify-center rounded-[10px] bg-accent text-accent-foreground">
          <Icon name={icon} size={18} />
        </span>
        <h1 className="m-0 text-[26px] font-[650] tracking-tight">{title}</h1>
        {lead && <span className="text-sm text-muted-foreground">{lead}</span>}
        <span className="flex-1" />
        {aside}
      </header>
      {children}
    </main>
  );
}

const ORIGIN: Record<NavEntry['origin'], string> = { core: 'Kern', module: 'Modul', extension: 'Erweiterung' };

/** A switched-on entry whose screens are not built yet: its place, what it will hold, where it comes from. */
export function EmptyEntry({ entry }: { entry: NavEntry }) {
  return (
    <Page title={entry.label} icon={entry.icon}>
      <section aria-label="Noch leer" className="surface flex flex-col items-start gap-2.5 px-6 py-8">
        <Badge tone="line">{entry.app ? `${ORIGIN[entry.origin]} der App ${entry.app}` : ORIGIN[entry.origin]}</Badge>
        <h2 className="m-0 text-lg font-[650]">Hier ist noch nichts.</h2>
        <p className="m-0 max-w-[62ch] text-muted-foreground">{entry.summary}</p>
        {entry.origin !== 'core' && (
          <p className="m-0 max-w-[62ch] text-sm text-muted-foreground">
            Eingeschaltet in <code className="rounded-[var(--radius-chip)] bg-muted px-1 font-mono text-[13px]">src/navigation.ts</code>; ohne den Eintrag verschwindet es aus der Konsole.
          </p>
        )}
      </section>
    </Page>
  );
}

/** A page the session's roles do not cover. The server refuses the data anyway. */
export function NoAccess({ entry, roles }: { entry: NavEntry; roles: string }) {
  return (
    <Page title={entry.label} icon={entry.icon}>
      <section aria-label="Kein Zugriff" className="surface flex flex-col items-start gap-2.5 px-6 py-8">
        <Badge tone="warn">Kein Zugriff</Badge>
        <h2 className="m-0 text-lg font-[650]">Deine Rolle sieht {entry.label} nicht.</h2>
        <p className="m-0 text-muted-foreground">Du bist angemeldet als {roles}. Wer mehr braucht, fragt eine Admin.</p>
        <a href={to('verwaltung/team')} className="jump text-sm">
          Team &amp; Zugriff ↗
        </a>
      </section>
    </Page>
  );
}
