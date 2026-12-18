import { Fragment } from 'react';
import type { DeploymentOutcome, Environment, EnvironmentKind, Project, Session } from '@/api/gen';
import { HEALTH_WORD, Monogram, StatusDot } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { concerns } from '@/lib/open';
import { byStage } from '@/lib/stages';
import { ago, at, endsIn, minutesUntil } from '@/lib/time';
import { cn } from '@/lib/utils';
import { hasFeature, useDeployments, useOffen, useProjects } from '@/resources';
import { to } from '@/router';
import { anchorHref, tagOf } from '../chat/items';
import { shortVersion } from './list';

const STAGE_NAME: Record<EnvironmentKind, string> = { sandbox: 'Sandbox', dev: 'dev', prod: 'prod' };

/** One environment: version, age, change, ref, expiry, distance to dev. */
/** The host of a link for its title; the URL itself when it is not absolute. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function EnvironmentTile({ env }: { env: Environment }) {
  const title = env.version?.title ?? env.name;
  const label = `${env.kind === 'sandbox' ? env.name : STAGE_NAME[env.kind]}: ${title}`;
  const behind = env.behindDev ?? 0;
  const soon = env.expiresAt !== undefined && minutesUntil(env.expiresAt) < 60;
  const version = shortVersion(env);
  return (
    <Card aria-label={label} className="flex min-w-0 flex-1 flex-col gap-2 px-4 py-3.5">
      <div className="flex items-center gap-2">
        <StatusDot health={env.health} label={env.status.ready ? HEALTH_WORD[env.health] : `nicht bereit${env.status.reason ? `: ${env.status.reason}` : ''}`} />
        <strong className="text-sm">{env.kind === 'sandbox' ? env.name : STAGE_NAME[env.kind]}</strong>
        <span className="flex-1" />
        {env.deployedAt !== undefined && <span className="text-xs text-muted-foreground">{ago(env.deployedAt)}</span>}
      </div>
      {env.url === undefined ? (
        <span className="font-mono text-[13px] font-semibold">{version}</span>
      ) : (
        <a href={env.url} title={`${hostOf(env.url)} öffnen`} className="font-mono text-[13px] font-semibold no-underline hover:underline">
          {version} ↗
        </a>
      )}
      <div className="text-[15px] font-[650] leading-tight">{title}</div>
      {env.version?.ref !== undefined && (
        <Badge tone={env.kind === 'sandbox' ? 'info' : 'line'} className="self-start font-mono text-[11px]" title={env.kind === 'prod' ? 'Release' : 'Branch'}>
          {env.version.ref}
        </Badge>
      )}
      {env.expiresAt !== undefined && (
        <span className={cn('mt-auto text-xs', soon ? 'font-[650] text-warn' : 'text-muted-foreground')}>{endsIn(env.expiresAt)}</span>
      )}
      <div
        className={cn(
          'border-t border-muted pt-2 text-xs',
          env.kind === 'sandbox' && 'text-muted-foreground',
          env.kind !== 'sandbox' && behind === 0 && 'font-[650] text-ok',
          env.kind !== 'sandbox' && behind > 0 && 'font-[650] text-warn',
        )}
      >
        {env.kind !== 'sandbox' && behind === 0 ? 'auf Stand' : `${behind} ${behind === 1 ? 'Commit' : 'Commits'} hinter dev`}
      </div>
    </Card>
  );
}

/** Environments always left to right: sandboxes, dev, prod. */
export function Environments({ project }: { project: Project }) {
  const ordered = byStage(project.environments);
  const stages = (['sandbox', 'dev', 'prod'] as const).map((kind) => ordered.filter((e) => e.kind === kind)).filter((g) => g.length > 0);
  const platform = project.kind === 'platform';
  return (
    <section aria-labelledby="env-title" className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2.5">
        <h2 id="env-title" className="m-0 text-base font-bold">
          {platform ? 'Cluster' : 'Umgebungen'}
        </h2>
        <span className="text-[13px] text-muted-foreground">{platform ? 'dev → prod' : 'Sandboxen → dev → prod'}</span>
      </div>
      <ol aria-label="Umgebungen von links nach rechts" className="m-0 flex list-none flex-wrap items-stretch gap-2.5 p-0">
        {stages.map((group, i) => (
          <Fragment key={group[0]?.kind ?? i}>
            {i > 0 && (
              <li aria-hidden="true" className="self-center text-xl text-muted-foreground max-sm:hidden">
                →
              </li>
            )}
            {group.map((env) => (
              <li key={env.name} className="flex min-w-0 flex-[1_1_220px]">
                <EnvironmentTile env={env} />
              </li>
            ))}
          </Fragment>
        ))}
      </ol>
    </section>
  );
}

const OUTCOME: Record<DeploymentOutcome, { text: string; tone: 'ok' | 'bad' | 'warn' | 'neutral' }> = {
  succeeded: { text: 'erfolgreich', tone: 'ok' },
  failed: { text: 'fehlgeschlagen', tone: 'bad' },
  progressing: { text: 'läuft', tone: 'neutral' },
  'rolled-back': { text: 'zurückgerollt', tone: 'warn' },
};

/** The last deploys of the project, newest first. */
function DeploysCard({ project }: { project: Project }) {
  const deployments = useDeployments(project.id);
  const items = deployments.data?.items.slice(0, 5);
  return (
    <section aria-labelledby="deploys-title" className="surface flex flex-[2_1_420px] flex-col gap-1.5 px-[18px] py-4">
      <h2 id="deploys-title" className="m-0 mb-1 text-base font-bold">
        Letzte Deploys
      </h2>
      {items === undefined && <p className="m-0 text-sm text-muted-foreground">Lädt …</p>}
      {items?.length === 0 && <p className="m-0 text-sm text-muted-foreground">Noch keine Deploys.</p>}
      {items !== undefined && items.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {items.map((d) => (
            <li key={d.id} className="flex min-h-10 flex-wrap items-center gap-2 text-sm">
              <Badge tone="line" className="font-mono">
                {d.env}
              </Badge>
              <span className="min-w-0 flex-1 truncate font-semibold">{d.version.title ?? d.version.ref ?? d.version.digest.slice(7, 14)}</span>
              {d.by !== undefined && <span className="text-xs text-muted-foreground">{d.by.name}</span>}
              <span className="text-xs text-muted-foreground">{at(d.at)}</span>
              <Badge tone={OUTCOME[d.outcome].tone}>{OUTCOME[d.outcome].text}</Badge>
            </li>
          ))}
        </ul>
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
        Offen bei mir in {project.name}
      </h2>
      {open.length === 0 && <p className="m-0 text-sm text-muted-foreground">Nichts offen.</p>}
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
        Apps auf der Plattform
      </h2>
      {projects.data?.items
        .filter((p) => p.kind === 'app')
        .map((p) => (
          <a key={p.id} href={to(`projekte/${p.id}`)} className="flex min-h-9 items-center gap-2 text-sm font-semibold no-underline">
            <Monogram name={p.name} size="xs" />
            <span className="flex-1">{p.name}</span>
            <StatusDot health={p.health} label={HEALTH_WORD[p.health]} />
          </a>
        ))}
    </section>
  );
}

/** Überblick: environments left to right, then the last deploys and what is open. */
export function Overview({ project, session }: { project: Project; session: Session }) {
  return (
    <>
      <Environments project={project} />
      <div className="flex flex-wrap items-start gap-4">
        <DeploysCard project={project} />
        {project.kind === 'platform' ? <PlatformApps /> : hasFeature(session, 'offen') && <OpenCard project={project} />}
      </div>
    </>
  );
}
