import type { ReactNode } from 'react';
import type { Glance as GlanceData } from '@/api/gen';
import { Icon, type IconName } from '@/components/icons';
import { HEALTH_WORD, StatusDot } from '@/components/people';
import { cn } from '@/lib/utils';
import { useGlance } from '@/resources';
import { to } from '@/router';
import { alertAnchor, monitoringHref } from '@/screens/projects/project';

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

function appsValue(glance: GlanceData): { value: string; tone: 'ok' | 'warn' | 'bad' } {
  const { bad, warn } = glance.health;
  if (bad > 0) return { value: `${bad} ${bad === 1 ? 'Störung' : 'Störungen'}`, tone: 'bad' };
  if (warn > 0) return { value: `${warn} auffällig`, tone: 'warn' };
  return { value: 'alle gesund', tone: 'ok' };
}

/**
 * "Auf einen Blick" above Offen: apps, alerts, deploys and owner tasks,
 * readable without a click. Each tile links to where the detail lives.
 */
export function Glance() {
  const { data: glance } = useGlance();
  if (glance === undefined) return null;
  const health = appsValue(glance);
  const worst = glance.alerts.worst;
  const nameOf = (id: string | undefined) => glance.projects.find((p) => p.id === id)?.name ?? id ?? '';
  const deploys =
    glance.deploys.failed === 0 ? `Heute ${glance.deploys.today} Deploys, alle grün` : `Heute ${glance.deploys.today} Deploys, ${glance.deploys.failed} rot`;
  const tasks = glance.tasks.due + glance.tasks.overdue;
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
            {glance.projects.map((p) => (
              <span key={p.id} className="inline-flex items-center gap-1.5">
                <StatusDot health={p.health} label={`${p.name}: ${HEALTH_WORD[p.health]}`} />
                {p.name}
              </span>
            ))}
          </span>
        </Tile>
        <Tile
          id="glance-alerts"
          icon="alert"
          title="Alarme"
          value={glance.alerts.open === 0 ? 'keine' : `${glance.alerts.open} offen`}
          tone={glance.alerts.open === 0 ? 'ok' : worst?.severity === 'bad' ? 'bad' : 'warn'}
          href={worst?.project === undefined ? to('projekte') : monitoringHref(worst.project, { env: worst.env }, alertAnchor(worst.id))}
        >
          <span className="block truncate">{worst ? `${nameOf(worst.project)}: ${worst.title}` : 'Alles ruhig.'}</span>
        </Tile>
        {tasks > 0 && (
          <Tile id="glance-tasks" icon="key" title="Aufgaben" value={`${tasks} offen`} tone={glance.tasks.overdue > 0 ? 'warn' : 'ok'}>
            {glance.tasks.overdue > 0 ? `${glance.tasks.overdue} überfällig` : 'keine überfällig'}
          </Tile>
        )}
      </ul>
    </section>
  );
}
