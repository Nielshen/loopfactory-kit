import type { Project, Session } from '@/api/gen';
import { Icon, type IconName } from '@/components/icons';
import { HEALTH_WORD, Monogram, StatusDot } from '@/components/people';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { hasFeature, useChannels, useOffen, useProject } from '@/resources';
import { to } from '@/router';
import { de } from '@/text/de';
import { channelOf, JumpLink, openFor, PlatformMark } from './list';
import { MonitoringTab } from './monitoring';
import { Overview } from './overview';

export type ProjectTab = 'ueberblick' | 'monitoring';

/**
 * The tabs a project has, each behind the session feature that gives it a
 * source. Sicherheit, Docs and Architektur come back with their capability.
 */
export const TABS: readonly { id: ProjectTab; label: string; icon: IconName; title: string; feature: string }[] = [
  { id: 'ueberblick', label: 'Überblick', icon: 'overview', title: 'Umgebungen, Deploys, Offen', feature: 'projects' },
  { id: 'monitoring', label: 'Monitoring', icon: 'monitoring', title: 'Laufzeit: Metriken, Alarme', feature: 'monitoring' },
];

export function isProjectTab(tab: string): tab is ProjectTab {
  return TABS.some((t) => t.id === tab);
}

/** The tabs the session's features switch on. */
export function tabsFor(session: Session): typeof TABS {
  return TABS.filter((t) => hasFeature(session, t.feature));
}

/** Deep link to project › tab. */
export function tabHref(projectId: string, tab: ProjectTab): string {
  return to(tab === 'ueberblick' ? `projekte/${projectId}` : `projekte/${projectId}/${tab}`);
}

function Header({ project, tab, session }: { project: Project; tab: ProjectTab; session: Session }) {
  const offen = useOffen(hasFeature(session, 'offen'));
  const channels = useChannels(hasFeature(session, 'chat'));
  const channel = channelOf(channels.data?.items, project.id);
  const open = openFor(offen.data?.items, project.id);
  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <Button variant="surface" size="icon" asChild>
          <a href={to('projekte')} aria-label="Zurück zu Projekte" title="Alle Projekte">
            <Icon name="back" strokeWidth={2.2} />
          </a>
        </Button>
        {project.kind === 'platform' ? <PlatformMark size="lg" /> : <Monogram name={project.name} size="lg" />}
        <h1 className="m-0 text-[22px] font-[650] tracking-tight md:text-[26px]">{project.name}</h1>
        <span className="mx-1">
          <StatusDot health={project.health} label={HEALTH_WORD[project.health]} />
        </span>
        {project.links.map((link) => (
          <JumpLink key={link.label} {...link} />
        ))}
        {channel && <JumpLink label={`# ${channel.name}`} url={to(`chat/${channel.id}`)} title="Kanal des Projekts" />}
        <span className="flex-1" />
        {open > 0 && channel && (
          <Button variant="default" className="rounded-full" asChild>
            <a href={to(`chat/${channel.id}`)} title={`Offen im Chat, in # ${channel.name}`}>
              {open} offen →
            </a>
          </Button>
        )}
      </div>
      <nav aria-label="Projekt" className="flex gap-1 overflow-x-auto border-b border-border">
        {tabsFor(session).map((t) => {
          const active = t.id === tab;
          return (
            <a
              key={t.id}
              href={tabHref(project.id, t.id)}
              title={t.title}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'inline-flex min-h-11 flex-none items-center gap-2 px-3.5 text-[15px] font-semibold no-underline',
                active ? 'text-primary shadow-[inset_0_-3px_0_var(--primary)]' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon name={t.icon} size={17} />
              {t.label}
            </a>
          );
        })}
      </nav>
    </header>
  );
}

/** One project, the platform or an app: its header, its tabs, the tab. */
export function ProjectScreen({ projectId, tab, session }: { projectId: string; tab: ProjectTab; session: Session }) {
  const project = useProject(projectId);
  if (project.data === undefined) {
    if (project.error === null) return <main className="p-8 text-muted-foreground">Lädt …</main>;
    return (
      <main className="mx-auto box-border flex max-w-[1360px] flex-col gap-2 px-3 pb-14 pt-6 md:px-8">
        <h1 className="m-0 text-[22px] font-[650]">{project.error.code === 'not-found' ? 'Projekt nicht gefunden' : 'Projekt nicht geladen'}</h1>
        <p className="m-0 text-muted-foreground">{de.errors[project.error.code]}</p>
      </main>
    );
  }
  return (
    <main className="mx-auto box-border flex max-w-[1360px] flex-col gap-5 px-3 pb-14 pt-4 md:px-8 md:pt-6">
      <Header project={project.data} tab={tab} session={session} />
      {tab === 'ueberblick' && <Overview project={project.data} session={session} />}
      {tab === 'monitoring' && <MonitoringTab project={project.data} />}
    </main>
  );
}
