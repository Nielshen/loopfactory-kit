import { Fragment } from 'react';
import { KindBadge, Monogram, StatusDot } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { BallItem, Environment, Metric, Project } from '@/data/contracts';
import { useCan, useLoad } from '@/data/source';
import { concerns } from '@/lib/open';
import { byStage } from '@/lib/stages';
import { ago, endsIn, minutesUntil } from '@/lib/time';
import { cn } from '@/lib/utils';
import { to } from '@/router';

const STAGE_NAME: Record<Environment['kind'], string> = { sandbox: 'Sandbox', dev: 'dev', prod: 'prod' };

/** One environment: commit, age, change, ref, who rolled it out, expiry, distance to dev. */
export function EnvironmentTile({ env }: { env: Environment }) {
  const label = `${STAGE_NAME[env.kind]}: ${env.title}`;
  const behind = env.behindDev;
  const soon = env.expiresAt !== undefined && minutesUntil(env.expiresAt) < 60;
  const allowed = useCan();
  return (
    <Card aria-label={label} className="flex min-w-0 flex-1 flex-col gap-2 px-4 py-3.5">
      <div className="flex items-center gap-2">
        <StatusDot health={env.health} label={env.health === 'ok' ? 'läuft' : 'gestört'} />
        <strong className="text-sm">{STAGE_NAME[env.kind]}</strong>
        <span className="flex-1" />
        <span className="text-xs text-muted-foreground">{ago(env.deployedAt)}</span>
      </div>
      <a href={env.url} title={`${new URL(env.url).host} öffnen`} className="font-mono text-[13px] font-semibold no-underline hover:underline">
        {env.commit.sha}
        {env.commit.dirty && <span title="mit Änderungen, die noch kein Commit sind">*</span>} ↗
      </a>
      <div className="text-[15px] font-[650] leading-tight">{env.title}</div>
      {env.facts && (
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          {env.facts.map((f) => (
            <Fragment key={f.label}>
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd className="m-0 font-mono">{f.value}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {env.commit.dirty ? (
        <Badge tone="warn" className="self-start text-[11px]" title="Lokaler Stand, noch kein Commit">
          nicht committet
        </Badge>
      ) : (
        <Badge tone={env.kind === 'sandbox' ? 'info' : 'line'} className="self-start font-mono text-[11px]" title={env.kind === 'prod' ? 'Release' : 'Branch'}>
          {env.ref}
        </Badge>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-1.5 text-xs">
        {env.kind === 'prod' ? (
          <>
            {allowed('deploy') && (
              <Button variant="default" size="sm" title={`Die ${behind} Commits von dev nach prod`} disabled={behind === 0}>
                Ausrollen
              </Button>
            )}
            <Button variant="ghost" size="sm">
              Diff
            </Button>
          </>
        ) : (
          <KindBadge actor={env.deployedBy} />
        )}
        {env.expiresAt && <span className={soon ? 'font-[650] text-warn' : 'text-muted-foreground'}>{endsIn(env.expiresAt)}</span>}
      </div>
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
              <li key={env.id} className="flex min-w-0 flex-[1_1_220px]">
                <EnvironmentTile env={env} />
              </li>
            ))}
          </Fragment>
        ))}
      </ol>
    </section>
  );
}

export function Bars({ series, alert = false }: { series: readonly number[]; alert?: boolean }) {
  return (
    <div aria-hidden="true" className="mt-1.5 flex h-6 items-end gap-[3px]">
      {series.map((v, j) => (
        <span
          key={j}
          className={cn('flex-1 rounded-[2px]', alert && v > 0.3 ? 'bg-warn' : j === series.length - 1 ? 'bg-primary' : 'bg-accent')}
          style={{ height: `${Math.round(v * 100)}%` }}
        />
      ))}
    </div>
  );
}

function MetricsCard({ project, metrics }: { project: Project; metrics: readonly Metric[] }) {
  return (
    <section aria-labelledby="metrics-title" className="surface flex flex-[2_1_420px] flex-col gap-3 px-[18px] py-4">
      <div className="flex items-center gap-2">
        <h2 id="metrics-title" className="m-0 text-base font-bold">
          {project.kind === 'platform' ? 'Knoten heute' : 'prod heute'}
        </h2>
        <span className="flex-1" />
        <a href={to(`projekte/${project.id}/monitoring`)} className="jump">
          Monitoring ↗
        </a>
      </div>
      <div className="grid grid-cols-3 gap-3">
        {metrics.map((m) => (
          <div key={m.label} title={m.title}>
            <div className="text-xs text-muted-foreground">{m.label}</div>
            <div className="text-[22px] font-[650]">{m.value}</div>
            <Bars series={m.series} />
          </div>
        ))}
      </div>
    </section>
  );
}

/** The Sicherheit tile: what is critical, links to the tab. */
function SecurityTile({ project }: { project: Project }) {
  const overview = useLoad((s) => s.overview(project.id), project.id);
  if (overview === undefined) return null;
  const { security } = overview;
  return (
    <section aria-labelledby="sec-tile" className="surface flex flex-[1_1_240px] flex-col gap-1.5 px-[18px] py-4">
      <div className="flex items-center gap-2">
        <h2 id="sec-tile" className="m-0 text-base font-bold">
          Sicherheit
        </h2>
        {project.kind === 'platform' && <span className="text-[13px] text-muted-foreground">alle Apps</span>}
        <span className="flex-1" />
        <a href={to(`projekte/${project.id}/sicherheit`)} className="jump" aria-label="Zum Tab Sicherheit">
          ↗
        </a>
      </div>
      <div className="flex items-center gap-2 text-lg font-[650]">
        <StatusDot health={security.critical > 0 ? 'bad' : 'ok'} />
        {security.critical > 0 ? `${security.critical} kritisch` : 'nichts Kritisches'}
      </div>
      <span className="text-sm">{security.headline}</span>
      <span className="text-[13px] text-muted-foreground">{security.detail}</span>
    </section>
  );
}

function OpenCard({ project, items }: { project: Project; items: readonly BallItem[] }) {
  const open = items.filter((item) => concerns(item, project.id));
  return (
    <section aria-labelledby="open-title" className="surface flex flex-[1_1_300px] flex-col gap-1.5 px-[18px] py-4">
      <h2 id="open-title" className="m-0 mb-1 text-base font-bold">
        Offen bei mir in {project.name}
      </h2>
      {open.length === 0 && <p className="m-0 text-sm text-muted-foreground">Nichts offen.</p>}
      {open.map((item) => (
        <a key={item.id} href={to(`chat/${project.channelId}`, item.anchor?.messageId ? { m: item.anchor.messageId } : {})} className="flex min-h-10 items-center gap-2.5 text-sm font-semibold no-underline">
          <Badge tone={item.tag.tone}>{item.tag.text}</Badge>
          <span className="flex-1">{item.title}</span>
        </a>
      ))}
    </section>
  );
}

function PlatformCards({ project }: { project: Project }) {
  const overview = useLoad((s) => s.overview(project.id), project.id);
  const projects = useLoad((s) => s.projects());
  return (
    <>
      <section aria-labelledby="upd-title" className="surface flex flex-[2_1_420px] flex-col gap-1.5 px-[18px] py-4">
        <div className="flex items-center gap-2">
          <h2 id="upd-title" className="m-0 text-base font-bold">
            Updates
          </h2>
          <span className="text-[13px] text-muted-foreground">Renovate</span>
          <span className="flex-1" />
          <a href={to(`chat/${project.channelId}`)} className="jump">
            # {project.channelId} ↗
          </a>
        </div>
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {overview?.updates.map((u) => (
            <li key={u.name} className="flex min-h-10 flex-wrap items-center gap-2 text-sm">
              <strong className="font-[650]">
                {u.name}{' '}
                <span className="font-mono text-xs text-muted-foreground">
                  {u.from} → {u.to}
                </span>
              </strong>
              <Badge tone="line">{u.kind}</Badge>
              <span className="flex-1" />
              <Badge tone={u.state.tone}>{u.state.text}</Badge>
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="apps-title" className="surface flex flex-[1_1_260px] flex-col gap-1.5 px-[18px] py-4">
        <h2 id="apps-title" className="m-0 text-base font-bold">
          Apps auf der Plattform
        </h2>
        {projects
          ?.filter((p) => p.kind === 'app')
          .map((p) => (
            <a key={p.id} href={to(`projekte/${p.id}`)} className="flex min-h-9 items-center gap-2 text-sm font-semibold no-underline">
              <Monogram name={p.name} size="xs" />
              <span className="flex-1">{p.name}</span>
              <StatusDot health={p.health} label={p.healthText} />
            </a>
          ))}
      </section>
    </>
  );
}

/** Überblick: environments left to right, then today's numbers, what is open, the Sicherheit tile. */
export function Overview({ project, items }: { project: Project; items: readonly BallItem[] }) {
  return (
    <>
      <Environments project={project} />
      <div className="flex flex-wrap items-start gap-4">
        {project.kind === 'platform' ? <PlatformCards project={project} /> : <MetricsCard project={project} metrics={project.metrics} />}
        {project.kind === 'app' && <OpenCard project={project} items={items} />}
        <SecurityTile project={project} />
      </div>
    </>
  );
}
