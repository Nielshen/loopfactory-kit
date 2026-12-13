import { Icon } from '@/components/icons';
import { Monogram, StatusDot } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { App, BallItem, Tone } from '@/data/contracts';
import { useLoad } from '@/data/source';
import { cn } from '@/lib/utils';
import { to } from '@/router';

/** How far prod is from dev, as the Apps list shows it. */
export function prodState(app: App): { text: string; tone: Tone } {
  const prod = app.environments.find((e) => e.kind === 'prod');
  if (prod === undefined) return { text: 'keine', tone: 'neutral' };
  if (prod.health === 'bad') return { text: 'Störung', tone: 'bad' };
  if (prod.behindDev > 0) return { text: `${prod.behindDev} hinter dev`, tone: 'warn' };
  return { text: 'auf Stand', tone: 'ok' };
}

export function openFor(ball: readonly BallItem[] | undefined, appId: string): number {
  return ball?.filter((item) => item.appId === appId).length ?? 0;
}

const TONE_TILE: Record<Tone, string> = {
  neutral: 'bg-muted text-foreground',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  bad: 'bg-bad-soft text-bad',
  info: 'bg-info-soft text-info',
  agent: 'bg-agent-soft text-agent',
};

/** A small link to something outside the console, marked ↗. */
export function JumpLink({ label, url, title }: { label: string; url: string; title: string }) {
  return (
    <a
      href={url}
      title={title}
      className="inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-full bg-muted px-2.5 text-[13px] font-semibold text-foreground no-underline hover:bg-accent hover:text-accent-foreground"
    >
      <Icon name="external" size={12} strokeWidth={2.4} />
      {label}
      <span className="sr-only"> (öffnet {new URL(url).host})</span>
    </a>
  );
}

/** Apps: one card per app with its way from sandboxes to prod. */
export function Apps() {
  const apps = useLoad((s) => s.apps());
  const ball = useLoad((s) => s.ball(), 'ball');
  return (
    <main className="mx-auto box-border flex max-w-[1360px] flex-col gap-4 px-8 pb-14 pt-6">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="m-0 text-[28px] font-[650] tracking-tight">Apps</h1>
        {apps && <Badge className="text-[13px]">{apps.length}</Badge>}
        <span className="flex-1" />
        <Button variant="default" title="Der dev-agent legt Repo, Umgebungen und Docs an">
          + Neue App
        </Button>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(380px,1fr))] gap-4">
        {apps?.map((app) => {
          const prod = prodState(app);
          const dev = app.environments.find((e) => e.kind === 'dev');
          const sandboxes = app.environments.filter((e) => e.kind === 'sandbox').length;
          const open = openFor(ball, app.id);
          return (
            <Card key={app.id} className="flex flex-col gap-3.5 px-[18px] py-4" aria-labelledby={`app-${app.id}`}>
              <div className="flex items-center gap-2.5">
                <Monogram name={app.name} size="lg" />
                <h2 id={`app-${app.id}`} className="m-0 text-lg font-[650]">
                  <a href={to(`apps/${app.id}`)} className="no-underline hover:underline">
                    {app.name}
                  </a>
                </h2>
                <StatusDot health={app.health} label={app.healthText} />
                <span className="flex-1" />
                {open > 0 && (
                  <a href={to('', { app: app.id })} title="Offen in Home" className="no-underline">
                    <Badge tone="count">{open} offen</Badge>
                  </a>
                )}
              </div>
              <dl className="m-0 grid grid-cols-3 gap-1.5" title="Sandboxen → dev → prod">
                <div className="flex flex-col gap-0.5 rounded-lg bg-muted px-2.5 py-2">
                  <dt className="text-[11px] font-bold text-muted-foreground">Sandboxen</dt>
                  <dd className="m-0 text-sm font-bold">{sandboxes}</dd>
                </div>
                <div className="flex flex-col gap-0.5 rounded-lg bg-muted px-2.5 py-2">
                  <dt className="text-[11px] font-bold text-muted-foreground">dev</dt>
                  <dd className="m-0 font-mono text-[13px] font-semibold">{dev?.commit.sha ?? '–'}</dd>
                </div>
                <div className={cn('flex flex-col gap-0.5 rounded-lg px-2.5 py-2', TONE_TILE[prod.tone])}>
                  <dt className="text-[11px] font-bold">prod</dt>
                  <dd className="m-0 text-[13px] font-bold">{prod.text}</dd>
                </div>
              </dl>
              <div className="flex flex-wrap items-center gap-1.5">
                {app.links.map((link) => (
                  <JumpLink key={link.label} {...link} />
                ))}
                <span className="flex-1" />
                {app.extension && (
                  <Badge tone="info" title="Erweitert die Konsole">
                    {app.extension}
                  </Badge>
                )}
              </div>
            </Card>
          );
        })}
      </div>
    </main>
  );
}
