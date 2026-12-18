/**
 * Monitoring (AC-10): runtime health only. The four named panels of one
 * environment over 1 h, 24 h or 7 days, and the project's alerts. From an
 * alert the panel that shows it and the deploy before it are one link each
 * (J3). Environment and range are in the address, so a link can open them:
 * `/projekte/<id>/monitoring?env=prod&range=24h#alert-<id>`.
 *
 * Loaded on its own (`project.tsx` imports it with `import()`), with the
 * panels' code, so the console's first chunk stays small.
 */
import type { Alert, AlertSeverity, Deployment, Monitoring, MonitoringRange, PanelName, Project } from '@/api/gen';
import { envAnchor, HealthMark } from '@/components/env-tile';
import { panelAnchor, panelTitle, PanelFigure } from '@/components/panel';
import { Segmented } from '@/components/segmented';
import { Degraded } from '@/components/state/degraded';
import { Empty } from '@/components/state/empty';
import { ErrorState } from '@/components/state/error';
import { Forbidden } from '@/components/state/forbidden';
import { Loading } from '@/components/state/skeleton';
import { Stale } from '@/components/state/stale';
import { Badge } from '@/components/ui/badge';
import { byEnv } from '@/lib/stages';
import { since } from '@/lib/time';
import { cn } from '@/lib/utils';
import { useDeployments, useMonitoring, useRetry } from '@/resources';
import { href, navigate, usePlace } from '@/router';
import { t } from '@/text/lazy';
import { deployAnchor } from './overview';
import { alertAnchor, monitoringHref, PanelsSkeleton } from './project';

const RANGES: readonly { id: MonitoringRange; label: string }[] = (['1h', '24h', '7d'] as const).map((id) => ({
  id,
  label: t(`monitoring.rangesShort.${id}`),
}));

const isRange = (value: string | null): value is MonitoringRange => RANGES.some((r) => r.id === value);

/** The environment and range the address names, else prod (or the first) and 1 h. */
export function viewOf(project: Project, query: URLSearchParams): { env: string; range: MonitoringRange } {
  const names = byEnv(project.environments, (e) => e.name).map((e) => e.name);
  const asked = query.get('env');
  const env = asked !== null && names.includes(asked) ? asked : names.includes('prod') ? 'prod' : (names[0] ?? 'prod');
  const range = query.get('range');
  return { env, range: isRange(range) ? range : '1h' };
}

/**
 * The deploy before an alert: the newest one to its environment at or
 * before the time it fired. None when the page has no such deploy (the
 * row then links to the environment's tile). `deployments` is newest first.
 */
export function deployBefore(alert: Pick<Alert, 'env' | 'since'>, deployments: readonly Deployment[]): Deployment | undefined {
  if (alert.env === undefined) return undefined;
  const fired = Date.parse(alert.since);
  return deployments.find((d) => d.env === alert.env && Date.parse(d.at) <= fired);
}

const SEVERITY_RANK: Record<AlertSeverity, number> = { info: 0, warn: 1, bad: 2 };

/** The most severe firing alert of `env` per panel: a panel with a warning and a critical alert is critical. */
export function worstByPanel(alerts: readonly Alert[], env: string): Map<PanelName, Alert> {
  const worst = new Map<PanelName, Alert>();
  for (const a of alerts) {
    if (a.state !== 'firing' || a.env !== env || a.panel === undefined) continue;
    const known = worst.get(a.panel);
    if (known === undefined || SEVERITY_RANK[a.severity] > SEVERITY_RANK[known.severity]) worst.set(a.panel, a);
  }
  return worst;
}

const SEVERITY_HEALTH: Record<AlertSeverity, 'ok' | 'warn' | 'bad'> = { info: 'ok', warn: 'warn', bad: 'bad' };

function AlertRow({
  alert,
  project,
  range,
  deployments,
  targeted,
}: {
  alert: Alert;
  project: Project;
  range: MonitoringRange;
  deployments: readonly Deployment[] | undefined;
  targeted: boolean;
}) {
  const open = alert.state !== 'resolved';
  const env = alert.env;
  const deploy = deployments === undefined ? undefined : deployBefore(alert, deployments);
  const overview = (fragment: string) => href({ name: 'project', project: project.id, tab: 'ueberblick' }, {}, fragment);
  // The deploy's row when the page has it, else the environment's tile, which shows what runs there.
  const deployHref =
    deploy !== undefined ? overview(deployAnchor(deploy.id)) : env !== undefined && project.environments.some((e) => e.name === env) ? overview(envAnchor(env)) : undefined;
  return (
    <li
      id={alertAnchor(alert.id)}
      className={cn(
        'flex min-h-11 scroll-mt-24 flex-wrap items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-sm',
        open && alert.severity === 'warn' && 'bg-warn-soft',
        open && alert.severity === 'bad' && 'bg-bad-soft',
        targeted && 'ring-2 ring-primary',
      )}
    >
      <HealthMark health={open ? SEVERITY_HEALTH[alert.severity] : 'off'} word={open ? t(`monitoring.severity.${alert.severity}`) : t('monitoring.resolved')} />
      {open ? <strong className="font-[650]">{alert.title}</strong> : <span>{alert.title}</span>}
      {alert.summary !== undefined && <span className="text-[13px] text-muted-foreground">{alert.summary}</span>}
      <span className="flex-1" />
      {alert.silenced && <Badge tone="line">{t('monitoring.silenced')}</Badge>}
      {env !== undefined && <Badge tone="line">{env}</Badge>}
      <span className="text-xs text-muted-foreground">
        {t('monitoring.since')} <time dateTime={alert.since}>{since(alert.since)}</time>
      </span>
      {(alert.panel !== undefined || deployHref !== undefined) && (
        <span className="flex basis-full flex-wrap gap-1.5">
          {alert.panel !== undefined && (
            <a href={monitoringHref(project.id, { env, range }, panelAnchor(alert.panel))} className="jump text-xs">
              {t('monitoring.metric')}: {panelTitle(alert.panel)}
            </a>
          )}
          {deployHref !== undefined && env !== undefined && (
            <a href={deployHref} className="jump text-xs">
              {t('monitoring.lastDeploy', env)}
            </a>
          )}
        </span>
      )}
    </li>
  );
}

function Alerts({ data, project, range, fragment }: { data: Monitoring; project: Project; range: MonitoringRange; fragment: string }) {
  const deployments = useDeployments(project.id);
  return (
    <section aria-labelledby="alerts-title" className="surface flex flex-col gap-1 px-[18px] py-4">
      <h2 id="alerts-title" className="m-0 text-base font-bold">
        {t('monitoring.alerts')}
      </h2>
      {data.alerts.length === 0 ? (
        <Empty kind="done" title={t('monitoring.noAlerts')}>
          {t('monitoring.noAlertsText')}
        </Empty>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {data.alerts.map((a) => (
            <AlertRow key={a.id} alert={a} project={project} range={range} deployments={deployments.data?.items} targeted={fragment === alertAnchor(a.id)} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Monitoring: the panels of one environment and the project's alerts. */
export function MonitoringTab({ project }: { project: Project }) {
  const place = usePlace();
  const { env, range } = viewOf(project, place.query);
  const monitoring = useMonitoring(project.id, { env, range });
  const retry = useRetry();
  const envs = byEnv(project.environments, (e) => e.name);
  // The address holds the view, so that a reload or a shared link opens the same panels.
  const show = (next: { env?: string; range?: MonitoringRange }) => navigate(monitoringHref(project.id, { env, range, ...next }), { replace: true });
  const data = monitoring.data;
  const firing = worstByPanel(data?.alerts ?? [], env);
  const failed = data === undefined && monitoring.state === 'error' && monitoring.error !== null ? monitoring.error : null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 className="m-0 text-base font-bold">{t('monitoring.metrics')}</h2>
        <Segmented label={t('monitoring.range')} options={RANGES} value={range} onChange={(next) => show({ range: next })} />
        <Segmented label={t('monitoring.env')} options={envs.map((e) => ({ id: e.name, label: e.name }))} value={env} onChange={(next) => show({ env: next })} />
        <Stale snapshot={monitoring} section="insight" />
      </div>
      {data === undefined && monitoring.state === 'forbidden' ? (
        <Forbidden what={t('monitoring.the')} />
      ) : failed !== null ? (
        <ErrorState what={t('projects.sources.insight')} error={failed} works={t('monitoring.worksWithout')} onRetry={() => retry('monitoring', { params: { id: project.id }, query: { env, range } })} />
      ) : (
        <Loading loading={data === undefined} label={t('projects.sources.insight')} skeleton={<PanelsSkeleton />}>
          {data !== undefined && (
            <Degraded snapshot={monitoring} section="insight" source={t('projects.sources.insight')} className="flex flex-col gap-4">
              <ul aria-label={t('monitoring.metrics')} className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] gap-3 p-0">
                {data.panels.map((panel) => {
                  const alert = firing.get(panel.name);
                  const marked = alert === undefined || alert.severity === 'info' ? undefined : { severity: alert.severity, since: alert.since };
                  return (
                    <li key={panel.name} className="flex min-w-0">
                      <PanelFigure panel={panel} env={env} range={range} alert={marked} className="min-w-0 flex-1" />
                    </li>
                  );
                })}
              </ul>
              <Alerts data={data} project={project} range={range} fragment={place.fragment} />
            </Degraded>
          )}
        </Loading>
      )}
    </>
  );
}
