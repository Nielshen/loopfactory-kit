import { useState } from 'react';
import { StatusDot } from '@/components/people';
import { Segmented } from '@/components/segmented';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { Project } from '@/data/contracts';
import { useActions, useCan, useLoad } from '@/data/source';
import { cn } from '@/lib/utils';
import { to } from '@/router';
import { JumpLink } from './list';
import { Bars } from './overview';

const RANGES = [
  { id: '1h', label: '1 h' },
  { id: '24h', label: '24 h' },
  { id: '7d', label: '7 T' },
] as const;

/** Monitoring: runtime health only. Metrics and alerts; alerts also land in the project channel. */
export function MonitoringTab({ project }: { project: Project }) {
  const data = useLoad((s) => s.monitoring(project.id), `monitoring:${project.id}`);
  const { respond } = useActions();
  const canWrite = useCan()('write');
  const [range, setRange] = useState<(typeof RANGES)[number]['id']>('24h');
  if (data === undefined) return <p className="text-muted-foreground">Lädt …</p>;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2.5">
        <Segmented label="Zeitraum" options={RANGES} value={range} onChange={setRange} />
        <Badge tone="line" className="font-mono">
          {data.env}
        </Badge>
        <span className="flex-1" />
        {data.links.map((l) => (
          <JumpLink key={l.label} {...l} />
        ))}
      </div>
      <ul aria-label="Kennzahlen" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3 p-0">
        {data.metrics.map((m) => (
          <li key={m.label} title={m.title} className={cn('surface flex flex-col gap-1 px-4 py-3.5', m.alert && 'bg-warn-soft')}>
            <span className="text-xs text-muted-foreground">{m.label}</span>
            <strong className={cn('text-[22px] font-[650]', m.alert && 'text-warn')}>{m.value}</strong>
            <Bars series={m.series} alert={m.alert ?? false} />
          </li>
        ))}
      </ul>
      <section aria-labelledby="alerts-title" className="surface flex flex-col gap-1 px-[18px] py-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="alerts-title" className="m-0 text-base font-bold">
            Alarme
          </h2>
          <span className="text-[13px] text-muted-foreground">landen in # {project.channelId}</span>
        </div>
        {data.alerts.length === 0 && <p className="m-0 text-sm text-muted-foreground">Keine Alarme.</p>}
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {data.alerts.map((a) => (
            <li key={a.id} className={cn('flex min-h-11 flex-wrap items-center gap-2 rounded-[10px] px-2.5 text-sm', a.open && a.health === 'warn' && 'bg-warn-soft', a.open && a.health === 'bad' && 'bg-bad-soft')}>
              <StatusDot health={a.health} />
              {a.open ? <strong className="font-[650]">{a.title}</strong> : <span>{a.title}</span>}
              <span className="text-[13px] text-muted-foreground">{a.detail}</span>
              <span className="flex-1" />
              {canWrite && a.open && a.response === undefined && (
                <Button size="sm" className="bg-card" onClick={() => void respond(a.id, 'issue')}>
                  → Issue
                </Button>
              )}
              {a.response === 'issue' && <Badge tone="ok">Issue angelegt</Badge>}
              <a href={to(`chat/${a.anchor.channelId}`, a.anchor.messageId ? { m: a.anchor.messageId } : {})} className="jump" aria-label={`${a.title} im Chat`}>
                Im Chat ↗
              </a>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
