import { Fragment } from 'react';
import { Icon, type IconName } from '@/components/icons';
import { KindBadge, Monogram, StatusDot } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { BallItem, Environment, Project, Version } from '@/data/contracts';
import { useLoad } from '@/data/source';
import { ago, endsIn, minutesUntil } from '@/lib/time';
import { cn } from '@/lib/utils';
import { navigate, to, type Route } from '@/router';
import { JumpLink, openFor } from './apps';
import { Stub } from './stub';

export type AppTab = 'ueberblick' | 'monitoring' | 'docs' | 'architektur' | 'galerie';

const TABS: readonly { id: AppTab; label: string; icon: IconName; title: string }[] = [
  { id: 'ueberblick', label: 'Überblick', icon: 'overview', title: 'Umgebungen, Kennzahlen' },
  { id: 'monitoring', label: 'Monitoring', icon: 'monitoring', title: 'Metriken, Logs, Traces' },
  { id: 'docs', label: 'Docs', icon: 'docs', title: 'Docs, ADRs, RFCs' },
  { id: 'architektur', label: 'Architektur', icon: 'architecture', title: 'Diagramm als Code' },
  { id: 'galerie', label: 'Galerie', icon: 'gallery', title: 'Prototypen, Videos, Screenshots' },
];

export function isAppTab(tab: string): tab is AppTab {
  return TABS.some((t) => t.id === tab);
}

function tabHref(appId: string, tab: AppTab, version: string): string {
  const path = tab === 'ueberblick' ? `projekte/${appId}` : `projekte/${appId}/${tab}`;
  return to(path, version === 'main' ? {} : { fassung: version });
}

/** One app's workshop: the header with "Fassung ▾" and tabs, then the tab. */
export function AppScreen({ appId, tab, route }: { appId: string; tab: AppTab; route: Route }) {
  const app = useLoad((s) => s.project(appId), appId);
  const versions = useLoad((s) => s.versions(appId), appId);
  const ball = useLoad((s) => s.ball(), 'ball');
  const version = route.query.get('fassung') ?? 'main';
  if (app === undefined) return <main className="p-8 text-muted-foreground">Lädt …</main>;
  return (
    <main className="mx-auto box-border flex max-w-[1360px] flex-col gap-5 px-8 pb-14 pt-6">
      <AppHeader app={app} tab={tab} version={version} versions={versions ?? []} open={openFor(ball, app.id)} />
      {tab === 'ueberblick' ? (
        <Overview app={app} open={(ball ?? []).filter((item) => item.projectIds.includes(app.id))} />
      ) : (
        <Stub title={TABS.find((t) => t.id === tab)?.label ?? tab} headingLevel={2}>
          Folgt der Fassung <code className="font-mono text-[13px]">{version}</code>.
        </Stub>
      )}
    </main>
  );
}

function AppHeader({ app, tab, version, versions, open }: { app: Project; tab: AppTab; version: string; versions: readonly Version[]; open: number }) {
  const current = versions.find((v) => v.name === version);
  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <Button variant="surface" size="icon" asChild>
          <a href={to('projekte')} aria-label="Zurück zu Projekte" title="Alle Projekte">
            <Icon name="back" strokeWidth={2.2} />
          </a>
        </Button>
        <Monogram name={app.name} size="lg" />
        <h1 className="m-0 text-[26px] font-[650] tracking-tight">{app.name}</h1>
        <span className="mx-1">
          <StatusDot health={app.health} label={app.healthText} />
        </span>
        {app.links.map((link) => (
          <JumpLink key={link.label} {...link} />
        ))}
        <span className="flex-1" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="surface" className="rounded-lg" title="Welche Fassung du siehst: Docs, Architektur und Galerie folgen ihr">
              <Icon name="branch" size={15} />
              <span className="font-semibold text-muted-foreground">Fassung:</span>
              <span className="font-mono text-[13px]">{version}</span>
              <span aria-hidden="true">▾</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[440px]" aria-label="Fassung wählen">
            <DropdownMenuRadioGroup value={version} onValueChange={(name) => navigate(tabHref(app.id, tab, name))}>
              {versions.map((v) => (
                <DropdownMenuRadioItem key={v.name} value={v.name}>
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{v.name}</span>
                  <span className="whitespace-nowrap text-xs text-muted-foreground">
                    {v.protected ? 'geschützt' : `${v.ahead} ${v.ahead === 1 ? 'Commit' : 'Commits'}`}
                  </span>
                  {v.protected ? <Badge tone="line">Basis</Badge> : <KindBadge actor={v.author} />}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {open > 0 && (
          <Button variant="default" className="rounded-full" asChild>
            <a href={to(`chat/${app.channelId}`)} title={`Offen im Chat, gefiltert auf ${app.name}`}>
              {open} offen →
            </a>
          </Button>
        )}
      </div>
      <nav aria-label="App-Werkstatt" className="flex flex-wrap gap-1 border-b border-border">
        {TABS.map((t) => {
          const active = t.id === tab;
          return (
            <a
              key={t.id}
              href={tabHref(app.id, t.id, version)}
              title={t.title}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'inline-flex min-h-11 items-center gap-2 px-3.5 text-[15px] font-semibold no-underline',
                active ? 'text-primary shadow-[inset_0_-3px_0_var(--primary)]' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon name={t.icon} size={17} />
              {t.label}
            </a>
          );
        })}
      </nav>
      {version !== 'main' && (
        <div role="status" className="flex flex-wrap items-center gap-2.5 rounded-lg bg-info-soft py-2 pl-3.5 pr-2 text-[13px] font-[650] text-info">
          <Icon name="branch" size={15} />
          <span className="font-mono">{version}</span>
          {current && (
            <span>
              · {current.ahead} {current.ahead === 1 ? 'Commit' : 'Commits'} vor main · {current.author.name}
            </span>
          )}
          <span className="flex-1" />
          <Button size="sm" className="bg-card text-foreground" asChild>
            <a href={tabHref(app.id, tab, 'main')}>Zu main</a>
          </Button>
        </div>
      )}
    </header>
  );
}

function Overview({ app, open }: { app: Project; open: readonly BallItem[] }) {
  const sandboxes = app.environments.filter((e) => e.kind === 'sandbox');
  const stages = [sandboxes, app.environments.filter((e) => e.kind === 'dev'), app.environments.filter((e) => e.kind === 'prod')].filter(
    (group) => group.length > 0,
  );
  return (
    <>
      <section aria-labelledby="env-title" className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2.5">
          <h2 id="env-title" className="m-0 text-base font-bold">
            Umgebungen
          </h2>
          <span className="text-[13px] text-muted-foreground" title="Sandboxen enden von selbst">
            Sandboxen → dev → prod
          </span>
        </div>
        <ol className="m-0 flex list-none flex-wrap items-stretch gap-2.5 p-0">
          {stages.map((group, i) => (
            <Fragment key={group[0]?.kind ?? i}>
              {i > 0 && (
                <li aria-hidden="true" className="self-center text-xl text-muted-foreground">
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
      <div className="flex flex-wrap gap-4">
        <section aria-labelledby="metrics-title" className="surface flex flex-[2_1_520px] flex-col gap-3 px-[18px] py-4">
          <h2 id="metrics-title" className="m-0 text-base font-bold">
            prod heute
          </h2>
          <div className="grid grid-cols-3 gap-3">
            {app.metrics.map((m) => (
              <div key={m.label} title={m.title}>
                <div className="text-xs text-muted-foreground">{m.label}</div>
                <div className="text-[22px] font-[650]">{m.value}</div>
                <div aria-hidden="true" className="mt-1.5 flex h-6 items-end gap-[3px]">
                  {m.series.map((v, j) => (
                    <span
                      key={j}
                      className={cn('flex-1 rounded-[2px]', j === m.series.length - 1 ? 'bg-primary' : 'bg-accent')}
                      style={{ height: `${Math.round(v * 100)}%` }}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
        <section aria-labelledby="open-title" className="surface flex flex-[1_1_340px] flex-col gap-1.5 px-[18px] py-4">
          <h2 id="open-title" className="m-0 mb-1 text-base font-bold">
            Offen in {app.name}
          </h2>
          {open.length === 0 && <p className="m-0 text-sm text-muted-foreground">Nichts offen.</p>}
          {open.map((item) => (
            <a key={item.id} href={to(`chat/${app.channelId}`)} className="flex min-h-10 items-center gap-2.5 text-sm font-semibold no-underline">
              <Badge tone={item.tag.tone}>{item.tag.text}</Badge>
              <span className="flex-1">{item.title}</span>
            </a>
          ))}
        </section>
      </div>
    </>
  );
}

const STAGE_NAME: Record<Environment['kind'], string> = { sandbox: 'Sandbox', dev: 'dev', prod: 'prod' };

/** One environment: commit, age, change, ref, who rolled it out, expiry, distance to dev. */
export function EnvironmentTile({ env }: { env: Environment }) {
  const label = `${STAGE_NAME[env.kind]}: ${env.title}`;
  const behind = env.behindDev;
  const soon = env.expiresAt !== undefined && minutesUntil(env.expiresAt) < 60;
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
            <Button variant="default" size="sm" title={`Die ${behind} Commits von dev nach prod`} disabled={behind === 0}>
              Ausrollen
            </Button>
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
