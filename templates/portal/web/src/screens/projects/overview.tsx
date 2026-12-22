/**
 * Überblick (AC-9): the environments left to right, Sandboxen → dev →
 * prod, each with what runs there; then the last deploys and what is open
 * for me. A deploy row has an anchor, `#deploy-<id>`, which an alert in
 * Monitoring links to as the deploy before it.
 */
import { Fragment } from 'react';
import type { Snapshot } from '@/api/cache';
import type { DeploymentOutcome, Health, Project, Session } from '@/api/gen';
import { CopyId, shortDigest, shortSha } from '@/components/copy-id';
import { EnvTile, HealthMark } from '@/components/env-tile';
import { Monogram } from '@/components/people';
import { Degraded } from '@/components/state/degraded';
import { Empty } from '@/components/state/empty';
import { ErrorState } from '@/components/state/error';
import { Forbidden } from '@/components/state/forbidden';
import { Loading, SkeletonRows } from '@/components/state/skeleton';
import { Badge } from '@/components/ui/badge';
import { concerns } from '@/lib/open';
import { projectRest } from '@/lib/rest';
import { byStage } from '@/lib/stages';
import { at } from '@/lib/time';
import { cn } from '@/lib/utils';
import { hasFeature, useDeployments, useOffen, useProjects, useRetry } from '@/resources';
import { to, usePlace } from '@/router';
import { t } from '@/text';
import { anchorHref, tagOf } from '../chat/items';

/** The anchor of a deploy's row: `/projekte/<id>#deploy-<id>`. */
export function deployAnchor(id: string): string {
  return `deploy-${id}`;
}

/** Environments always left to right: sandboxes, dev, prod. */
export function Environments({ project }: { project: Project }) {
  const ordered = byStage(project.environments);
  const stages = (['sandbox', 'dev', 'prod'] as const).map((kind) => ordered.filter((e) => e.kind === kind)).filter((g) => g.length > 0);
  const platform = project.kind === 'platform';
  return (
    <section aria-labelledby="environments-title" className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2.5">
        <h2 id="environments-title" className="m-0 text-base font-bold">
          {platform ? t('projects.overview.clusters') : t('projects.overview.environments')}
        </h2>
        <span className="text-[13px] text-muted-foreground">{platform ? t('projects.platformStages') : t('projects.appStages')}</span>
      </div>
      <ol aria-label={t('projects.overview.leftToRight')} className="m-0 flex list-none flex-wrap items-stretch gap-2.5 p-0">
        {stages.map((group, i) => (
          <Fragment key={group[0]?.kind ?? i}>
            {i > 0 && (
              <li aria-hidden="true" className="self-center text-xl text-muted-foreground max-sm:hidden">
                →
              </li>
            )}
            {group.map((env) => (
              <li key={env.name} className="flex min-w-0 flex-[1_1_220px] scroll-mt-24">
                <EnvTile env={env} />
              </li>
            ))}
          </Fragment>
        ))}
      </ol>
    </section>
  );
}

const OUTCOME: Record<DeploymentOutcome, Health> = {
  succeeded: 'ok',
  failed: 'bad',
  progressing: 'unknown',
  'rolled-back': 'warn',
};

/** How many deploys the card shows, unless a link names an older one. */
const SHOWN = 5;

/** The last deploys of the project, newest first. */
function DeploysCard({ project }: { project: Project }) {
  const deployments = useDeployments(project.id);
  const retry = useRetry();
  const { fragment } = usePlace();
  const all = deployments.data?.items;
  // The history names images, so a static website has none in it.
  const site = project.environments.some((e) => e.site !== undefined);
  // A link to an older deploy (from an alert) shows the list down to it.
  const named = all?.findIndex((d) => deployAnchor(d.id) === fragment) ?? -1;
  const items = all?.slice(0, Math.max(SHOWN, named + 1));
  return (
    <section aria-labelledby="deploys-title" className="surface flex min-w-0 flex-[2_1_420px] flex-col gap-1.5 px-[18px] py-4">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h2 id="deploys-title" className="m-0 text-base font-bold">
          {t('projects.overview.deploys')}
        </h2>
      </div>
      {all === undefined && deployments.state === 'forbidden' ? (
        <Forbidden what={t('projects.overview.theDeploys')} compact />
      ) : all === undefined && deployments.state === 'error' && deployments.error !== null ? (
        <ErrorState what={t('projects.overview.deploysWhat')} plural compact error={deployments.error} onRetry={() => retry('deployments', { params: { id: project.id } })} />
      ) : (
        <Loading loading={all === undefined} label={t('projects.overview.deploysWhat')} skeleton={<SkeletonRows rows={3} />}>
          {items !== undefined && (
            <Degraded snapshot={deployments} section="delivery" source={t('projects.sources.delivery')}>
              {items.length === 0 ? (
                <Empty kind="unused" title={site ? t('projects.noSiteDeploys') : t('projects.noDeploys')}>
                  {site ? t('projects.noSiteDeploysText') : t('projects.noDeploysText')}
                </Empty>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                  {items.map((d) => (
                    <li
                      key={d.id}
                      id={deployAnchor(d.id)}
                      className={cn('flex min-h-10 scroll-mt-24 flex-wrap items-center gap-x-2 gap-y-1 rounded-[10px] px-1 text-sm', fragment === deployAnchor(d.id) && 'ring-2 ring-primary')}
                    >
                      <Badge tone="line" className="font-mono">
                        {d.env}
                      </Badge>
                      <span className="min-w-0 flex-[1_1_160px] truncate font-semibold">{d.version.title ?? d.version.ref ?? shortDigest(d.version.digest)}</span>
                      {d.version.commit === undefined ? (
                        <CopyId label={t('projects.digest')} value={d.version.digest} short={shortDigest(d.version.digest)} />
                      ) : (
                        <CopyId label={t('projects.commit')} value={d.version.commit} short={shortSha(d.version.commit)} />
                      )}
                      {d.by !== undefined && <span className="text-xs text-muted-foreground">{d.by.name}</span>}
                      <time dateTime={d.at} className="text-xs text-muted-foreground">
                        {at(d.at)}
                      </time>
                      <HealthMark health={OUTCOME[d.outcome]} word={t(`projects.outcome.${d.outcome}`)} />
                    </li>
                  ))}
                </ul>
              )}
            </Degraded>
          )}
        </Loading>
      )}
    </section>
  );
}

function OpenCard({ project }: { project: Project }) {
  const offen = useOffen();
  const open = offen.data?.items.filter((item) => item.mine && concerns(item, project.id)) ?? [];
  return (
    <section aria-labelledby="open-title" className="surface flex flex-[1_1_300px] flex-col gap-1.5 px-[18px] py-4">
      <h2 id="open-title" className="m-0 mb-1 text-base font-bold">
        {t('projects.overview.openFor', project.name)}
      </h2>
      {offen.data !== undefined && open.length === 0 && <Empty kind="done" title={t('projects.overview.nothingOpen')} />}
      {open.map((item) => {
        const tag = tagOf(item);
        const content = (
          <>
            <Badge tone={tag.tone}>{tag.text}</Badge>
            <span className="flex-1">{item.title}</span>
          </>
        );
        const href = anchorHref(item);
        return href === undefined ? (
          <span key={item.id} className="flex min-h-10 items-center gap-2.5 text-sm font-semibold">
            {content}
          </span>
        ) : (
          <a key={item.id} href={href} className="flex min-h-10 items-center gap-2.5 text-sm font-semibold no-underline">
            {content}
          </a>
        );
      })}
    </section>
  );
}

/** The apps the platform runs, with their health. */
function PlatformApps() {
  const projects = useProjects();
  return (
    <section aria-labelledby="apps-title" className="surface flex flex-[1_1_260px] flex-col gap-1.5 px-[18px] py-4">
      <h2 id="apps-title" className="m-0 text-base font-bold">
        {t('projects.overview.platformApps')}
      </h2>
      {projects.data?.items
        .filter((p) => p.kind === 'app')
        .map((p) => (
          <a key={p.id} href={to(`projekte/${p.id}`)} className="flex min-h-9 items-center gap-2 text-sm font-semibold no-underline">
            <Monogram name={p.name} size="xs" />
            <span className="flex-1">{p.name}</span>
            <HealthMark health={p.health} rest={projectRest(p)} />
          </a>
        ))}
    </section>
  );
}

/** Überblick: environments left to right, then the last deploys and what is open. */
export function Overview({ project, snapshot, session }: { project: Project; snapshot: Snapshot<Project>; session: Session }) {
  return (
    <>
      <Degraded snapshot={snapshot} section="delivery" source={t('projects.sources.delivery')}>
        <Environments project={project} />
      </Degraded>
      <div className="flex flex-wrap items-start gap-4">
        <DeploysCard project={project} />
        {project.kind === 'platform' ? <PlatformApps /> : hasFeature(session, 'offen') && <OpenCard project={project} />}
      </div>
    </>
  );
}
