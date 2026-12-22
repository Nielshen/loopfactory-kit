import { lazy, Suspense } from 'react';
import type { Snapshot } from '@/api/cache';
import type { MonitoringRange, Project, Session } from '@/api/gen';
import { HealthMark } from '@/components/env-tile';
import { Icon, type IconName } from '@/components/icons';
import { Monogram } from '@/components/people';
import { ErrorState } from '@/components/state/error';
import { Forbidden } from '@/components/state/forbidden';
import { Bone, Loading } from '@/components/state/skeleton';
import { Stale } from '@/components/state/stale';
import { Button } from '@/components/ui/button';
import { projectRest } from '@/lib/rest';
import { cn } from '@/lib/utils';
import { hasFeature, useChannels, useOffen, useProject, useRetry } from '@/resources';
import { href, to } from '@/router';
import { t } from '@/text';
import { channelOf, JumpLink, openFor, PlatformMark } from './list';
import { Overview } from './overview';

// Monitoring and its panels are a chunk of their own: they load when the tab is opened.
const MonitoringTab = lazy(() => import('./monitoring').then((m) => ({ default: m.MonitoringTab })));

/** The anchor of an alert: `/projekte/<id>/monitoring#alert-<id>`. */
export function alertAnchor(id: string): string {
  return `alert-${id}`;
}

/** The monitoring tab of a project at an environment and range, with an anchor. */
export function monitoringHref(projectId: string, view: { env?: string | undefined; range?: MonitoringRange }, fragment?: string): string {
  const query: Record<string, string> = {};
  if (view.env !== undefined) query['env'] = view.env;
  if (view.range !== undefined && view.range !== '1h') query['range'] = view.range;
  return href({ name: 'project', project: projectId, tab: 'monitoring' }, query, fragment);
}

/** The four panels while they load, in their final size. */
export function PanelsSkeleton() {
  return (
    <div aria-hidden="true" className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] gap-3">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="surface flex h-[178px] flex-col gap-3 px-4 py-3.5">
          <Bone className="w-1/3" />
          <Bone className="h-6 w-1/2" />
          <span className="mt-auto block h-16 rounded-md bg-muted motion-safe:animate-pulse" />
        </div>
      ))}
    </div>
  );
}

/** A project's header and tiles while it loads. */
const PROJECT_SKELETON = (
  <div className="flex flex-col gap-5">
    <div className="flex items-center gap-2.5">
      <span className="size-[34px] rounded-[10px] bg-muted" />
      <Bone className="h-6 w-48" />
    </div>
    <div className="flex flex-wrap gap-2.5">
      {[0, 1, 2].map((i) => (
        <div key={i} className="surface flex h-[190px] flex-[1_1_220px] flex-col gap-3 px-4 py-3.5">
          <Bone className="w-1/3" />
          <Bone className="w-2/3" />
          <Bone className="w-1/2" />
        </div>
      ))}
    </div>
  </div>
);

export type ProjectTab = 'ueberblick' | 'monitoring';

/**
 * The tabs a project has, each behind the session feature that gives it a
 * source. Sicherheit, Docs and Architektur come back with their capability.
 */
export const TABS: readonly { id: ProjectTab; label: string; icon: IconName; title: string; feature: string }[] = [
  { id: 'ueberblick', label: t('projects.tabs.ueberblick'), icon: 'overview', title: t('projects.tabs.ueberblickTitle'), feature: 'projects' },
  { id: 'monitoring', label: t('projects.sources.insight'), icon: 'monitoring', title: t('projects.tabs.monitoringTitle'), feature: 'monitoring' },
];

export function isProjectTab(tab: string): tab is ProjectTab {
  return TABS.some((entry) => entry.id === tab);
}

/** The tabs the session's features switch on. */
export function tabsFor(session: Session): typeof TABS {
  return TABS.filter((entry) => hasFeature(session, entry.feature));
}

/** Deep link to project › tab. */
export function tabHref(projectId: string, tab: ProjectTab): string {
  return to(tab === 'ueberblick' ? `projekte/${projectId}` : `projekte/${projectId}/${tab}`);
}

function Header({ project, snapshot, tab, session }: { project: Project; snapshot: Snapshot<Project>; tab: ProjectTab; session: Session }) {
  const offen = useOffen(hasFeature(session, 'offen'));
  const channels = useChannels(hasFeature(session, 'chat'));
  const channel = channelOf(channels.data?.items, project.id);
  const open = openFor(offen.data?.items, project.id);
  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <Button variant="surface" size="icon" asChild>
          <a href={to('projekte')} aria-label={t('projects.project.back')} title={t('projects.project.all')}>
            <Icon name="back" strokeWidth={2.2} />
          </a>
        </Button>
        {project.kind === 'platform' ? <PlatformMark size="lg" /> : <Monogram name={project.name} size="lg" />}
        <h1 className="m-0 text-[22px] font-[650] tracking-tight md:text-[26px]">{project.name}</h1>
        <HealthMark health={project.health} rest={projectRest(project)} className="mx-1 text-sm" />
        <Stale snapshot={snapshot} section="delivery" />
        {project.links.map((link) => (
          <JumpLink key={link.label} {...link} />
        ))}
        {channel && <JumpLink label={`# ${channel.name}`} url={to(`chat/${channel.id}`)} title={t('projects.projectChannel')} />}
        <span className="flex-1" />
        {open > 0 && channel && (
          <Button variant="default" className="rounded-full" asChild>
            <a href={to(`chat/${channel.id}`)} title={t('projects.project.openInChannel', channel.name)}>
              {t('projects.project.open', open)}
            </a>
          </Button>
        )}
      </div>
      <nav aria-label={t('projects.project.nav')} className="flex gap-1 overflow-x-auto border-b border-border">
        {tabsFor(session).map((entry) => {
          const active = entry.id === tab;
          return (
            <a
              key={entry.id}
              href={tabHref(project.id, entry.id)}
              title={entry.title}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'inline-flex min-h-11 flex-none items-center gap-2 px-3.5 text-[15px] font-semibold no-underline',
                active ? 'text-primary shadow-[inset_0_-3px_0_var(--primary)]' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon name={entry.icon} size={17} />
              {entry.label}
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
  const retry = useRetry();
  const data = project.data;
  const shell = 'mx-auto box-border flex max-w-[1360px] flex-col gap-5 px-3 pb-14 pt-4 md:px-8 md:pt-6';
  if (data === undefined && project.state === 'forbidden') {
    return (
      <main className={shell}>
        <Forbidden what={t('projects.project.this')} />
      </main>
    );
  }
  if (data === undefined && project.state === 'error' && project.error !== null) {
    if (project.error.code === 'not-found') {
      return (
        <main className={shell}>
          <h1 className="m-0 text-[22px] font-[650]">{t('projects.project.notFound')}</h1>
          <p className="m-0 text-muted-foreground">{t('errors.not-found')}</p>
        </main>
      );
    }
    return (
      <main className={shell}>
        <h1 className="m-0 text-[22px] font-[650]">{t('projects.project.nav')}</h1>
        <ErrorState what={t('projects.project.the')} error={project.error} works={t('projects.worksWithout')} onRetry={() => retry('project', { params: { id: projectId } })} />
      </main>
    );
  }
  return (
    <main className={shell}>
      <Loading loading={data === undefined} label={t('projects.project.the')} skeleton={PROJECT_SKELETON} className="flex flex-col gap-5">
        {data !== undefined && (
          <>
            <Header project={data} snapshot={project} tab={tab} session={session} />
            {tab === 'ueberblick' && <Overview project={data} snapshot={project} session={session} />}
            {tab === 'monitoring' && (
              <Suspense fallback={<Loading loading label={t('projects.sources.insight')} skeleton={<PanelsSkeleton />} />}>
                <MonitoringTab project={data} />
              </Suspense>
            )}
          </>
        )}
      </Loading>
    </main>
  );
}
