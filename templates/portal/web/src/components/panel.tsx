/**
 * One named monitoring panel (plan 2.4, AC-10): its last value, a small
 * line of its values over the range, and the same values as a table.
 * Hand-written SVG instead of a chart library, to keep the bundle small.
 *
 * The figure is named by its title; the chart is one image whose name says
 * what it shows in words (last, highest and lowest value); the table, the
 * text alternative, renders its rows only once it is opened. A gap in the
 * data stays a gap: the line breaks there and the table says so.
 */
import { useId, useState } from 'react';
import type { MonitoringRange, Panel, PanelName, PanelUnit } from '@/api/gen';
import { Icon } from '@/components/icons';
import { number } from '@/lib/format';
import { clock, day, since as sinceText } from '@/lib/time';
import { cn } from '@/lib/utils';
import { t } from '@/text/lazy';

/** A panel's title. */
export function panelTitle(name: PanelName): string {
  return t(`monitoring.panels.${name}`);
}

/** The anchor of a panel: `/projekte/<id>/monitoring#panel-<name>`. */
export function panelAnchor(name: PanelName): string {
  return `panel-${name}`;
}

/** A value in words of its unit. */
export function formatValue(value: number, unit: PanelUnit): string {
  if (unit === 'per-second') return t('monitoring.units.perSecond', number(value, 1));
  if (unit === 'ratio') return t('monitoring.units.percent', number(value * 100, 2));
  if (unit === 'seconds') return value < 1 ? t('monitoring.units.ms', number(value * 1000)) : t('monitoring.units.s', number(value, 2));
  return t('monitoring.units.gib', number(value / 1024 ** 3, 1));
}

/** The time of the value at `index`, as an epoch in ms. */
export function timeOf(panel: Pick<Panel, 'start' | 'stepSeconds'>, index: number): number {
  return Date.parse(panel.start) + index * panel.stepSeconds * 1000;
}

/** "14:02" within a day's range, "18.12. 14:02" over a week. */
export function formatTime(ms: number, range: MonitoringRange): string {
  return range === '7d' ? `${day(ms)} ${clock(ms)}` : clock(ms);
}

/** The last value that is not a gap. */
export function lastValue(values: readonly (number | null)[]): number | undefined {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    const v = values[i];
    if (v !== null && v !== undefined) return v;
  }
  return undefined;
}

/** What the chart shows, in words: its accessible name. */
export function describePanel(panel: Panel, env: string, range: MonitoringRange): string {
  const title = panelTitle(panel.name);
  const known = panel.values.filter((v): v is number => v !== null);
  const last = lastValue(panel.values);
  if (last === undefined) return t('monitoring.empty', title, env, t(`monitoring.ranges.${range}`));
  const format = (v: number) => formatValue(v, panel.unit);
  return t('monitoring.summary', title, env, t(`monitoring.ranges.${range}`), format(last), format(Math.max(...known)), format(Math.min(...known)));
}

const WIDTH = 300;
const HEIGHT = 64;

/**
 * The line's path in a `WIDTH` × `HEIGHT` box, from 0 at the bottom to the
 * highest value near the top; every run of values without a gap is one
 * sub-path, and a lone value a dot.
 */
export function linePath(values: readonly (number | null)[]): string {
  const max = Math.max(0, ...values.map((v) => v ?? 0));
  const step = values.length > 1 ? WIDTH / (values.length - 1) : 0;
  const y = (v: number) => (max === 0 ? HEIGHT - 1 : HEIGHT - 1 - (v / max) * (HEIGHT - 6));
  const parts: string[] = [];
  let open = false;
  values.forEach((v, i) => {
    if (v === null) {
      open = false;
      return;
    }
    const point = `${(i * step).toFixed(1)} ${y(v).toFixed(1)}`;
    parts.push(open ? `L${point}` : `M${point}`);
    // A run of one is a dot: a zero-length line with round caps.
    if (!open && (i === values.length - 1 || values[i + 1] === null)) parts.push('h0');
    open = true;
  });
  return parts.join(' ');
}

function Chart({ panel, label, alertAt, tone }: { panel: Panel; label: string; alertAt: number | undefined; tone: 'normal' | 'warn' | 'bad' }) {
  const steps = Math.max(1, panel.values.length - 1);
  const alertX = alertAt === undefined ? undefined : ((alertAt - timeOf(panel, 0)) / (panel.stepSeconds * 1000)) * (WIDTH / steps);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      className={cn('block h-16 w-full overflow-visible', tone === 'normal' ? 'text-primary' : tone === 'warn' ? 'text-warn' : 'text-bad')}
    >
      <line x1="0" x2={WIDTH} y1={HEIGHT - 0.5} y2={HEIGHT - 0.5} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
      {alertX !== undefined && alertX >= 0 && alertX <= WIDTH && (
        <line x1={alertX} x2={alertX} y1="0" y2={HEIGHT} stroke="currentColor" strokeDasharray="3 3" strokeOpacity="0.7" vectorEffect="non-scaling-stroke" />
      )}
      <path d={linePath(panel.values)} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** The values as a table; its rows only while it is open. */
function Values({ panel, range, title }: { panel: Panel; range: MonitoringRange; title: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="text-xs" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="inline-flex min-h-6 cursor-pointer items-center font-semibold text-muted-foreground hover:text-foreground">{t('monitoring.table')}</summary>
      {open && (
        <div className="mt-1.5 max-h-60 overflow-auto rounded-lg border border-border" tabIndex={0} role="region" aria-label={`${title}: ${t('monitoring.table')}`}>
          <table className="w-full border-collapse">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr className="text-left text-muted-foreground">
                <th scope="col" className="px-2 py-1 font-semibold">
                  {t('monitoring.time')}
                </th>
                <th scope="col" className="px-2 py-1 text-right font-semibold">
                  {t('monitoring.value')}
                </th>
              </tr>
            </thead>
            <tbody>
              {panel.values.map((v, i) => (
                <tr key={i} className="border-t border-border">
                  <td className="px-2 py-0.5 font-mono">{formatTime(timeOf(panel, i), range)}</td>
                  <td className="px-2 py-0.5 text-right font-mono">{v === null ? t('monitoring.gap') : formatValue(v, panel.unit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

/**
 * A panel of one environment over one range. `alert` is the firing alert
 * whose panel this is: the panel takes its colour and marks its start.
 */
export function PanelFigure({
  panel,
  env,
  range,
  alert,
  className,
}: {
  panel: Panel;
  env: string;
  range: MonitoringRange;
  alert?: { severity: 'warn' | 'bad'; since: string } | undefined;
  className?: string;
}) {
  const titleId = useId();
  const title = panelTitle(panel.name);
  const last = lastValue(panel.values);
  const first = panel.values.length > 0 ? formatTime(timeOf(panel, 0), range) : '';
  const end = panel.values.length > 0 ? formatTime(timeOf(panel, panel.values.length - 1), range) : '';
  const tone = alert === undefined ? 'normal' : alert.severity;
  const since = alert === undefined ? undefined : Date.parse(alert.since);
  return (
    <figure
      id={panelAnchor(panel.name)}
      aria-labelledby={titleId}
      data-alert={alert?.severity}
      className={cn('surface m-0 flex scroll-mt-24 flex-col gap-1 px-4 py-3.5', alert?.severity === 'warn' && 'bg-warn-soft', alert?.severity === 'bad' && 'bg-bad-soft', className)}
    >
      <figcaption className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <h3 id={titleId} className="m-0 text-xs font-semibold text-muted-foreground">
          {title}
        </h3>
        {alert !== undefined && since !== undefined && (
          <span className={cn('inline-flex items-center gap-1 text-xs font-[650]', alert.severity === 'bad' ? 'text-bad' : 'text-warn')}>
            <Icon name="alert" size={13} />
            {t('monitoring.alertSince', sinceText(alert.since))}
          </span>
        )}
      </figcaption>
      <strong className={cn('text-[22px] font-[650]', alert?.severity === 'warn' && 'text-warn', alert?.severity === 'bad' && 'text-bad')}>
        {last === undefined ? '–' : formatValue(last, panel.unit)}
      </strong>
      <Chart panel={panel} label={describePanel(panel, env, range)} alertAt={since} tone={tone} />
      <div aria-hidden="true" className="flex justify-between text-[11px] text-muted-foreground">
        <span>{first}</span>
        <span>{end}</span>
      </div>
      <Values panel={panel} range={range} title={t('monitoring.inEnv', title, env)} />
    </figure>
  );
}
