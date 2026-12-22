import type { BallItem, Channel, Project, Session } from '@/api/gen';
import { HealthMark, hostOf, shortVersion } from '@/components/env-tile';
import { Icon } from '@/components/icons';
import { Monogram } from '@/components/people';
import { Degraded } from '@/components/state/degraded';
import { Empty } from '@/components/state/empty';
import { ErrorState } from '@/components/state/error';
import { Forbidden } from '@/components/state/forbidden';
import { Bone, Loading } from '@/components/state/skeleton';
import { Stale } from '@/components/state/stale';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { concerns } from '@/lib/open';
import { projectRest } from '@/lib/rest';
import { byStage } from '@/lib/stages';
import { cn } from '@/lib/utils';
import { hasFeature, useChannels, useOffen, useProjects, useRetry } from '@/resources';
import { to } from '@/router';
import { t } from '@/text';

type Tone = 'neutral' | 'ok' | 'warn' | 'bad';

/** How far prod is from dev, as the list shows it; for a static website also what it serves. */
export function prodState(project: Project): { text: string; tone: Tone } {
  const prod = project.environments.find((e) => e.kind === 'prod');
  if (prod === undefined) return { text: t('projects.prod.none'), tone: 'neutral' };
  if (prod.health === 'bad') return { text: t('projects.prod.bad'), tone: 'bad' };
  const behind = prod.behindDev;
  // Absent is unknown, not 0: what runs there, then.
  if (behind === undefined) return { text: shortVersion(prod), tone: 'neutral' };
  const distance = behind > 0 ? t('projects.prod.behind', behind) : t('projects.upToDate');
  return { text: prod.site === undefined ? distance : `${shortVersion(prod)} · ${distance}`, tone: behind > 0 ? 'warn' : 'ok' };
}

/** What waits on me in the project. */
export function openFor(items: readonly BallItem[] | undefined, projectId: string): number {
  return items?.filter((item) => item.mine && concerns(item, projectId)).length ?? 0;
}

/** The project's channel, when the session has chat. */
export function channelOf(channels: readonly Channel[] | undefined, projectId: string): Channel | undefined {
  return channels?.find((c) => c.project === projectId);
}

const TONE_TILE: Record<Tone, string> = {
  neutral: 'bg-muted text-foreground',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  bad: 'bg-bad-soft text-bad',
};

/** A small link, marked ↗; one outside the console names its host to screen readers. */
export function JumpLink({ label, url, title }: { label: string; url: string; title?: string }) {
  const external = /^https?:/.test(url);
  return (
    <a
      href={url}
      title={title}
      className="inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-full bg-muted px-2.5 text-[13px] font-semibold text-foreground no-underline hover:bg-accent hover:text-accent-foreground"
    >
      {label} ↗{external && <span className="sr-only">{t('projects.opens', new URL(url).host)}</span>}
    </a>
  );
}

/** The platform's mark: a server on the primary colour. */
export function PlatformMark({ size = 'md' }: { size?: 'xs' | 'md' | 'lg' }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex flex-none items-center justify-center bg-primary text-primary-foreground',
        size === 'xs' && 'size-[18px] rounded-[5px]',
        size === 'md' && 'size-[22px] rounded-[var(--radius-chip)]',
        size === 'lg' && 'size-[34px] rounded-[10px]',
      )}
    >
      <Icon name="server" size={size === 'lg' ? 18 : 11} strokeWidth={2.4} />
    </span>
  );
}

function OpenBadge({ channel, open }: { channel: Channel | undefined; open: number }) {
  if (open === 0) return null;
  const badge = <Badge tone="count">{t('projects.open', open)}</Badge>;
  return channel === undefined ? (
    badge
  ) : (
    <a href={to(`chat/${channel.id}`)} title={t('projects.openInChat')} className="no-underline">
      {badge}
    </a>
  );
}

function Title({ project }: { project: Project }) {
  return (
    <>
      <h3 id={`project-${project.id}`} className="m-0 text-lg font-[650]">
        <a href={to(`projekte/${project.id}`)} className="no-underline hover:underline">
          {project.name}
        </a>
      </h3>
      <HealthMark health={project.health} rest={projectRest(project)} />
    </>
  );
}

function PlatformCard({ project, open, channel }: { project: Project; open: number; channel: Channel | undefined }) {
  const prod = prodState(project);
  return (
    <Card aria-labelledby={`project-${project.id}`} className="flex flex-wrap items-center gap-4 px-[18px] py-4">
      <div className="flex items-center gap-2.5">
        <PlatformMark size="lg" />
        <Title project={project} />
      </div>
      <dl className="m-0 flex flex-[1_1_360px] flex-wrap gap-1.5" title={t('projects.platformStages')}>
        {byStage(project.environments).map((env) => {
          const isProd = env.kind === 'prod';
          return (
            <div key={env.name} className={cn('flex flex-1 flex-col gap-0.5 rounded-lg px-2.5 py-2', isProd ? TONE_TILE[prod.tone] : 'bg-muted')}>
              <dt className="text-[11px] font-bold">{env.name}</dt>
              <dd className="m-0 font-mono text-xs font-semibold">{isProd ? prod.text : shortVersion(env)}</dd>
            </div>
          );
        })}
      </dl>
      <div className="flex items-center gap-1.5">
        <OpenBadge channel={channel} open={open} />
        {channel && <JumpLink label={`# ${channel.name}`} url={to(`chat/${channel.id}`)} title={t('projects.platformChannel')} />}
      </div>
    </Card>
  );
}

function AppCard({ project, open, channel }: { project: Project; open: number; channel: Channel | undefined }) {
  const prod = prodState(project);
  const dev = project.environments.find((e) => e.kind === 'dev');
  const sandboxes = project.environments.filter((e) => e.kind === 'sandbox').length;
  // A website is its address: on the card, unless a link of the project names it.
  const address = project.environments.find((e) => e.kind === 'prod' && e.site !== undefined)?.url;
  const links = address === undefined || project.links.some((l) => l.url === address) ? project.links : [{ label: hostOf(address), url: address }, ...project.links];
  return (
    <Card className="flex flex-col gap-3.5 px-[18px] py-4" aria-labelledby={`project-${project.id}`}>
      <div className="flex items-center gap-2.5">
        <Monogram name={project.name} size="lg" />
        <Title project={project} />
        <span className="flex-1" />
        <OpenBadge channel={channel} open={open} />
      </div>
      <dl className="m-0 grid grid-cols-3 gap-1.5" title={t('projects.appStages')}>
        <div className="flex flex-col gap-0.5 rounded-lg bg-muted px-2.5 py-2">
          <dt className="text-[11px] font-bold text-muted-foreground">{t('projects.sandboxes')}</dt>
          <dd className="m-0 text-sm font-bold">{sandboxes}</dd>
        </div>
        <div className="flex flex-col gap-0.5 rounded-lg bg-muted px-2.5 py-2">
          <dt className="text-[11px] font-bold text-muted-foreground">{t('projects.stage.dev')}</dt>
          <dd className="m-0 font-mono text-[13px] font-semibold">{dev === undefined ? '–' : shortVersion(dev)}</dd>
        </div>
        <div className={cn('flex flex-col gap-0.5 rounded-lg px-2.5 py-2', TONE_TILE[prod.tone])}>
          <dt className="text-[11px] font-bold">{t('projects.stage.prod')}</dt>
          <dd className="m-0 text-[13px] font-bold">{prod.text}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center gap-1.5">
        {channel && <JumpLink label={`# ${channel.name}`} url={to(`chat/${channel.id}`)} title={t('projects.projectChannel')} />}
        {links.map((link) => (
          <JumpLink key={link.label} {...link} />
        ))}
      </div>
    </Card>
  );
}

/** The list's layout while it loads: the platform's row and three app cards. */
const LIST_SKELETON = (
  <div className="flex flex-col gap-3">
    <div className="surface flex h-[74px] items-center gap-3 px-[18px]">
      <span className="size-[34px] rounded-[10px] bg-muted" />
      <Bone className="w-40" />
    </div>
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,360px),1fr))] gap-4">
      {[0, 1, 2].map((i) => (
        <div key={i} className="surface flex h-[168px] flex-col gap-3 px-[18px] py-4">
          <Bone className="w-1/2" />
          <Bone className="mt-auto h-11 w-full" />
        </div>
      ))}
    </div>
  </div>
);

/**
 * Projekte: the platform pinned on top, then the apps. The list is the
 * monitoring overview. The platform's project comes only to those who run
 * it: the server leaves it out for everyone else.
 */
export function Projects({ session }: { session: Session }) {
  const projects = useProjects();
  const offen = useOffen(hasFeature(session, 'offen'));
  const channels = useChannels(hasFeature(session, 'chat'));
  const retry = useRetry();
  const items = offen.data?.items;
  const channelList = channels.data?.items;
  const list = projects.data?.items;
  const platform = list?.filter((p) => p.kind === 'platform') ?? [];
  const apps = list?.filter((p) => p.kind === 'app') ?? [];
  return (
    <main className="mx-auto box-border flex max-w-[1360px] flex-col gap-3 px-3 pb-14 pt-4 md:px-8 md:pt-6">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="m-0 text-[28px] font-[650] tracking-tight">{t('projects.title')}</h1>
        <Stale snapshot={projects} section="delivery" />
      </div>
      {list === undefined && projects.state === 'forbidden' ? (
        <Forbidden what={t('projects.theProjects')} />
      ) : list === undefined && projects.state === 'error' && projects.error !== null ? (
        <ErrorState what={t('projects.projects')} plural error={projects.error} works={t('projects.worksWithout')} onRetry={() => retry('projects')} />
      ) : (
        <Loading loading={list === undefined} label={t('projects.title')} skeleton={LIST_SKELETON}>
          {list !== undefined && (
            <Degraded snapshot={projects} section="delivery" source={t('projects.sources.delivery')} className="flex flex-col gap-3">
              {platform.length > 0 && (
                <section aria-labelledby="group-platform" className="flex flex-col gap-2">
                  <h2 id="group-platform" className="m-0 px-1 pt-2 text-xs font-bold text-muted-foreground">
                    {t('projects.platform')}
                  </h2>
                  {platform.map((p) => (
                    <PlatformCard key={p.id} project={p} open={openFor(items, p.id)} channel={channelOf(channelList, p.id)} />
                  ))}
                </section>
              )}
              <section aria-labelledby="group-apps" className="flex flex-col gap-2">
                <h2 id="group-apps" className="m-0 px-1 pt-2 text-xs font-bold text-muted-foreground">
                  {t('projects.apps', apps.length)}
                </h2>
                {apps.length === 0 ? (
                  <Empty kind="unused" title={t('projects.emptyTitle')}>
                    {t('projects.emptyText')}
                  </Empty>
                ) : (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,360px),1fr))] gap-4">
                    {apps.map((p) => (
                      <AppCard key={p.id} project={p} open={openFor(items, p.id)} channel={channelOf(channelList, p.id)} />
                    ))}
                  </div>
                )}
              </section>
            </Degraded>
          )}
        </Loading>
      )}
    </main>
  );
}
