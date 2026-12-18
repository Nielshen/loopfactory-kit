import { Icon, type IconName } from '@/components/icons';
import { KindBadge, Monogram, StatusDot } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { Project, Version } from '@/data/contracts';
import { useLoad, useSession } from '@/data/source';
import { can } from '@/lib/roles';
import { cn } from '@/lib/utils';
import { navigate, to, type Route } from '@/router';
import { Architecture } from './architecture';
import { Docs } from './docs';
import { JumpLink, openFor, PlatformMark } from './list';
import { MonitoringTab } from './monitoring';
import { Overview } from './overview';
import { PlatformStatus } from './platform-status';
import { Security } from './security';

export type ProjectTab = 'ueberblick' | 'monitoring' | 'sicherheit' | 'docs' | 'architektur';

/** Five tabs, the same for the platform and every app. */
export const TABS: readonly { id: ProjectTab; label: string; icon: IconName; title: string }[] = [
  { id: 'ueberblick', label: 'Überblick', icon: 'overview', title: 'Umgebungen, Kennzahlen' },
  { id: 'monitoring', label: 'Monitoring', icon: 'monitoring', title: 'Laufzeit: Metriken, Alarme' },
  { id: 'sicherheit', label: 'Sicherheit', icon: 'shield', title: 'Funde, Richtlinien, SBOM, Secrets, Zugriff, Audit' },
  { id: 'docs', label: 'Docs', icon: 'docs', title: 'Dokumente, ADRs, RFCs, Präsentationen, Videos' },
  { id: 'architektur', label: 'Architektur', icon: 'architecture', title: 'Diagramm als Code' },
];

export function isProjectTab(tab: string): tab is ProjectTab {
  return TABS.some((t) => t.id === tab);
}

/** Deep link to project › tab, keeping the Fassung. */
export function tabHref(projectId: string, tab: ProjectTab, version: string = 'main'): string {
  const path = tab === 'ueberblick' ? `projekte/${projectId}` : `projekte/${projectId}/${tab}`;
  return to(path, version === 'main' ? {} : { fassung: version });
}

function Header({ project, tab, version, versions, open }: { project: Project; tab: ProjectTab; version: string; versions: readonly Version[]; open: number }) {
  const current = versions.find((v) => v.name === version);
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
          <StatusDot health={project.health} label={project.healthText} />
        </span>
        {project.links.map((link) => (
          <JumpLink key={link.label} {...link} />
        ))}
        <JumpLink label={`# ${project.channelId}`} url={to(`chat/${project.channelId}`)} title="Kanal des Projekts" />
        <span className="flex-1" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="surface" className="rounded-lg" title="Welche Fassung du siehst: Docs und Architektur folgen ihr">
              <Icon name="branch" size={15} />
              <span className="font-semibold text-muted-foreground">Fassung:</span>
              <span className="font-mono text-[13px]">{version}</span>
              <span aria-hidden="true">▾</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[min(440px,92vw)]" aria-label="Fassung wählen">
            <DropdownMenuRadioGroup value={version} onValueChange={(name) => navigate(tabHref(project.id, tab, name))}>
              {versions.map((v) => (
                <DropdownMenuRadioItem key={v.name} value={v.name}>
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{v.name}</span>
                  <span className="whitespace-nowrap text-xs text-muted-foreground">
                    {v.protected ? 'geschützt' : `${v.ahead} ${v.ahead === 1 ? 'Commit' : 'Commits'}`}
                  </span>
                  {v.protected ? <Badge tone="line">Basis</Badge> : <KindBadge actor={v.author} />}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {open > 0 && (
          <Button variant="default" className="rounded-full" asChild>
            <a href={to(`chat/${project.channelId}`)} title={`Offen im Chat, in # ${project.channelId}`}>
              {open} offen →
            </a>
          </Button>
        )}
      </div>
      <nav aria-label="Projekt" className="flex gap-1 overflow-x-auto border-b border-border">
        {TABS.map((t) => {
          const active = t.id === tab;
          return (
            <a
              key={t.id}
              href={tabHref(project.id, t.id, version)}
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
      {version !== 'main' && (
        <div role="status" className="flex flex-wrap items-center gap-2.5 rounded-lg bg-info-soft py-2 pl-3.5 pr-2 text-[13px] font-[650] text-info">
          <Icon name="branch" size={15} />
          <span className="font-mono">{version}</span>
          {current && (
            <span>
              · {current.ahead} {current.ahead === 1 ? 'Commit' : 'Commits'} vor main · {current.author.name}
            </span>
          )}
          <span className="flex-1" />
          <Button size="sm" className="bg-card text-foreground" asChild>
            <a href={tabHref(project.id, tab, 'main')}>Zu main</a>
          </Button>
        </div>
      )}
    </header>
  );
}

/** The header and the five tabs; mounted only for those who may see the project in full. */
function ProjectTabs({ project, tab, version }: { project: Project; tab: ProjectTab; version: string }) {
  const versions = useLoad((s) => s.versions(project.id), project.id);
  const ball = useLoad((s) => s.ball(), 'ball');
  const me = useLoad((s) => s.me());
  return (
    <main className="mx-auto box-border flex max-w-[1360px] flex-col gap-5 px-3 pb-14 pt-4 md:px-8 md:pt-6">
      <Header project={project} tab={tab} version={version} versions={versions ?? []} open={openFor(ball, project.id, me?.id)} />
      {tab === 'ueberblick' && <Overview project={project} items={(ball ?? []).filter((item) => item.holder.id === me?.id)} />}
      {tab === 'monitoring' && <MonitoringTab project={project} />}
      {tab === 'sicherheit' && <Security project={project} />}
      {tab === 'docs' && <Docs project={project} version={version} />}
      {tab === 'architektur' && <Architecture project={project} version={version} />}
    </main>
  );
}

/**
 * One project, the platform or an app: header with "Fassung ▾", the five
 * tabs, the tab. A customer gets the platform read-only, whichever tab a
 * link names, and its tabs are never loaded.
 */
export function ProjectScreen({ projectId, tab, route }: { projectId: string; tab: ProjectTab; route: Route }) {
  const project = useLoad((s) => s.project(projectId), projectId);
  const session = useSession();
  const version = route.query.get('fassung') ?? 'main';
  if (project === undefined || session === undefined) return <main className="p-8 text-muted-foreground">Lädt …</main>;
  if (project.kind === 'platform' && !can(session, 'platform.full')) return <PlatformStatus project={project} />;
  return <ProjectTabs project={project} tab={tab} version={version} />;
}
