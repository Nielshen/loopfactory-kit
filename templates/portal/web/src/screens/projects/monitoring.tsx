import { useState } from 'react';
import type { AlertSeverity, MonitoringRange, Panel, PanelName, PanelUnit, Project } from '@/api/gen';
import { StatusDot } from '@/components/people';
import { Segmented } from '@/components/segmented';
import { Badge } from '@/components/ui/badge';
import { byEnv } from '@/lib/stages';
import { at } from '@/lib/time';
import { cn } from '@/lib/utils';
import { useMonitoring } from '@/resources';
import { de } from '@/text/de';

const RANGES: readonly { id: MonitoringRange; label: string }[] = [
  { id: '1h', label: '1 h' },
  { id: '24h', label: '24 h' },
  { id: '7d', label: '7 T' },
];

const PANEL: Record<PanelName, string> = {
  http_rate: 'Anfragen',
  http_5xx_rate: 'Fehlerquote',
  http_p95: 'Antwortzeit p95',
  host_memory: 'Speicher',
};

/** A panel's last value in words of its unit. */
export function formatValue(value: number, unit: PanelUnit): string {
  const number = (n: number, digits = 0) => new Intl.NumberFormat('de-DE', { maximumFractionDigits: digits }).format(n);
  if (unit === 'per-second') return `${number(value, 1)}/s`;
  if (unit === 'ratio') return `${number(value * 100, 2)} %`;
  if (unit === 'seconds') return value < 1 ? `${number(value * 1000)} ms` : `${number(value, 2)} s`;
  return `${number(value / 1024 ** 3, 1)} GiB`;
}

/** The values as bars of their own maximum; a gap stays a gap. */
function Bars({ values, alert }: { values: readonly (number | null)[]; alert: boolean }) {
  const max = Math.max(0, ...values.map((v) => v ?? 0));
  return (
    <div aria-hidden="true" className="mt-1.5 flex h-6 items-end gap-px">
      {values.map((v, j) => (
        <span
          key={j}
          className={cn('flex-1 rounded-[1px]', alert ? 'bg-warn' : j === values.length - 1 ? 'bg-primary' : 'bg-accent')}
          style={{ height: `${v === null || max === 0 ? 0 : Math.max(4, Math.round((v / max) * 100))}%` }}
        />
      ))}
    </div>
  );
}

function PanelTile({ panel, alert }: { panel: Panel; alert: boolean }) {
  const last = [...panel.values].reverse().find((v) => v !== null);
  return (
    <li className={cn('surface flex flex-col gap-1 px-4 py-3.5', alert && 'bg-warn-soft')}>
      <span className="text-xs text-muted-foreground">{PANEL[panel.name]}</span>
      <strong className={cn('text-[22px] font-[650]', alert && 'text-warn')}>{last === undefined || last === null ? '–' : formatValue(last, panel.unit)}</strong>
      <Bars values={panel.values} alert={alert} />
    </li>
  );
}

const SEVERITY: Record<AlertSeverity, 'ok' | 'warn' | 'bad'> = { info: 'ok', warn: 'warn', bad: 'bad' };

/** Monitoring: runtime health only. Panels of one environment and the project's alerts. */
export function MonitoringTab({ project }: { project: Project }) {
  const envs = byEnv(project.environments, (e) => e.name);
  const [env, setEnv] = useState(() => project.environments.find((e) => e.kind === 'prod')?.name ?? envs[0]?.name ?? 'prod');
  const [range, setRange] = useState<MonitoringRange>('1h');
  const monitoring = useMonitoring(project.id, { env, range });
  const data = monitoring.data;
  const firing = new Set(data?.alerts.filter((a) => a.state === 'firing' && a.env === env).map((a) => a.panel));
  return (
    <>
      <div className="flex flex-wrap items-center gap-2.5">
        <Segmented label="Zeitraum" options={RANGES} value={range} onChange={setRange} />
        <Segmented label="Umgebung" options={envs.map((e) => ({ id: e.name, label: e.name }))} value={env} onChange={setEnv} />
        {monitoring.state === 'stale' && <Badge tone="warn">nicht aktuell</Badge>}
      </div>
      {data === undefined ? (
        <p className="m-0 text-muted-foreground">{monitoring.error === null ? 'Lädt …' : de.errors[monitoring.error.code]}</p>
      ) : (
        <>
          <ul aria-label="Kennzahlen" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3 p-0">
            {data.panels.map((panel) => (
              <PanelTile key={panel.name} panel={panel} alert={firing.has(panel.name)} />
            ))}
          </ul>
          <section aria-labelledby="alerts-title" className="surface flex flex-col gap-1 px-[18px] py-4">
            <h2 id="alerts-title" className="m-0 text-base font-bold">
              Alarme
            </h2>
            {data.alerts.length === 0 && <p className="m-0 text-sm text-muted-foreground">Keine Alarme.</p>}
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {data.alerts.map((a) => {
                const open = a.state !== 'resolved';
                return (
                  <li
                    key={a.id}
                    className={cn('flex min-h-11 flex-wrap items-center gap-2 rounded-[10px] px-2.5 text-sm', open && a.severity === 'warn' && 'bg-warn-soft', open && a.severity === 'bad' && 'bg-bad-soft')}
                  >
                    <StatusDot health={open ? SEVERITY[a.severity] : 'off'} label={open ? (a.severity === 'bad' ? 'kritisch' : 'Warnung') : 'behoben'} />
                    {open ? <strong className="font-[650]">{a.title}</strong> : <span>{a.title}</span>}
                    {a.summary !== undefined && <span className="text-[13px] text-muted-foreground">{a.summary}</span>}
                    <span className="flex-1" />
                    {a.silenced && <Badge tone="line">stumm</Badge>}
                    {a.env !== undefined && <Badge tone="line">{a.env}</Badge>}
                    <span className="text-xs text-muted-foreground">seit {at(a.since)}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        </>
      )}
    </>
  );
}
