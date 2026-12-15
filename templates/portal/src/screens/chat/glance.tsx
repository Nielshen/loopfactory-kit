import type { ReactNode } from 'react';
import { Icon, type IconName } from '@/components/icons';
import { Avatar, StatusDot } from '@/components/people';
import type { Project } from '@/data/contracts';
import { useCan, useLoad } from '@/data/source';
import { money } from '@/lib/time';
import { cn } from '@/lib/utils';
import { to } from '@/router';

function Tile({ id, icon, title, value, tone, href, children }: { id: string; icon: IconName; title: string; value: string; tone?: 'ok' | 'warn' | 'bad'; href?: string; children: ReactNode }) {
  return (
    <li className="flex min-w-0">
      <section aria-labelledby={id} className="surface flex min-w-0 flex-1 flex-col gap-1 px-4 py-3">
        <h3 id={id} className="m-0 flex items-center gap-1.5 text-xs font-bold text-muted-foreground">
          <Icon name={icon} size={14} />
          {href === undefined ? (
            title
          ) : (
            <a href={href} className="text-inherit no-underline hover:underline">
              {title} ↗
            </a>
          )}
        </h3>
        <div className={cn('text-lg font-[650] leading-tight', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-warn', tone === 'ok' && 'text-ok')}>{value}</div>
        <div className="min-w-0 text-[13px] text-muted-foreground">{children}</div>
      </section>
    </li>
  );
}

function appsValue(apps: readonly Project[]): { value: string; tone: 'ok' | 'warn' | 'bad' } {
  const bad = apps.filter((a) => a.health === 'bad').length;
  const warn = apps.filter((a) => a.health === 'warn').length;
  if (bad > 0) return { value: `${bad} ${bad === 1 ? 'Störung' : 'Störungen'}`, tone: 'bad' };
  if (warn > 0) return { value: `${warn} auffällig`, tone: 'warn' };
  return { value: 'alle gesund', tone: 'ok' };
}

/**
 * "Auf einen Blick" above Offen: apps, agents, alerts and costs, readable
 * without a click. Each tile links to where the detail lives; Kosten only
 * for roles that see costs.
 */
export function Glance({ projects }: { projects: readonly Project[] }) {
  const glance = useLoad((s) => s.glance(), 'glance');
  const allowed = useCan();
  const showCosts = allowed('costs.view');
  const costs = useLoad((s) => (showCosts ? s.costs() : Promise.resolve(undefined)), `costs:${showCosts}`);
  if (glance === undefined) return null;
  const apps = projects.filter((p) => p.kind === 'app');
  const health = appsValue(apps);
  const working = glance.agents.filter((a) => a.state === 'working');
  const waiting = glance.agents.filter((a) => a.state === 'waiting');
  // The worst first: one line names the alert that matters most.
  const alerts = [...glance.alerts].sort((a, b) => Number(b.health === 'bad') - Number(a.health === 'bad'));
  const first = alerts[0];
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
  const deploys =
    glance.deploys.failed === 0 ? `Heute ${glance.deploys.today} Deploys, alle grün` : `Heute ${glance.deploys.today} Deploys, ${glance.deploys.failed} rot`;
  return (
    <section aria-labelledby="glance-title" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 px-1">
        <h2 id="glance-title" className="m-0 text-xs font-bold text-muted-foreground">
          Auf einen Blick
        </h2>
        <span className="flex-1" />
        <span className={cn('text-xs font-semibold', glance.deploys.failed === 0 ? 'text-ok' : 'text-bad')}>{deploys}</span>
      </div>
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,210px),1fr))] gap-2.5 p-0">
        <Tile id="glance-apps" icon="apps" title="Apps" value={health.value} tone={health.tone} href={to('projekte')}>
          <span className="flex flex-wrap gap-x-2.5 gap-y-0.5">
            {apps.map((a) => (
              <span key={a.id} className="inline-flex items-center gap-1.5">
                <StatusDot health={a.health} label={`${a.name}: ${a.healthText}`} />
                {a.name}
              </span>
            ))}
          </span>
        </Tile>
        <Tile id="glance-agents" icon="bot" title="Agents" value={`${working.length} arbeiten`}>
          <span className="flex flex-wrap items-center gap-1">
            {working.map((r) => (
              <span key={r.id} role="img" aria-label={`${r.agent.name} ${r.task}, ${nameOf(r.projectId)}`} title={`${r.agent.name} ${r.task} · ${nameOf(r.projectId)}`} className="inline-flex">
                <Avatar actor={r.agent} size="sm" />
              </span>
            ))}
            {waiting.length > 0 && <span className="pl-1">· {waiting.length} wartet auf Antwort</span>}
          </span>
        </Tile>
        <Tile
          id="glance-alerts"
          icon="alert"
          title="Alarme"
          value={alerts.length === 0 ? 'keine' : `${alerts.length} offen`}
          {...(alerts.length === 0 ? { tone: 'ok' as const } : alerts.some((a) => a.health === 'bad') ? { tone: 'bad' as const } : { tone: 'warn' as const })}
          href={first ? to(`chat/${first.anchor.channelId}`, first.anchor.messageId ? { m: first.anchor.messageId } : {}) : to('projekte')}
        >
          <span className="block truncate">{first ? `${nameOf(first.projectId)}: ${first.title}` : 'Alles ruhig.'}</span>
        </Tile>
        {showCosts && costs && (
          <Tile id="glance-costs" icon="costs" title="Kosten" value={money(costs.monthToDate, costs.currency)} href={to('verwaltung/kosten')}>
            Prognose {money(costs.forecast, costs.currency)} · Budget {money(costs.budget, costs.currency)}
          </Tile>
        )}
      </ul>
    </section>
  );
}
