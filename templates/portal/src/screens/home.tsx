import { useState } from 'react';
import { Icon } from '@/components/icons';
import { Avatar, HolderChip, Monogram, StatusDot } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { BallAction, BallDetail, BallItem } from '@/data/contracts';
import { useBallActions, useLoad } from '@/data/source';
import { ago, endsIn, money } from '@/lib/time';
import { cn } from '@/lib/utils';
import { to, type Route } from '@/router';

const DONE_TEXT: Record<Exclude<BallAction, 'primary'>, string> = {
  done: 'Erledigt',
  issue: 'Als Issue angelegt',
  ignore: 'Ignoriert',
};

/** Home: the inbox. "Bei mir" holds what waits on you, "Bei anderen" who else has the ball. */
export function Home({ route }: { route: Route }) {
  const me = useLoad((s) => s.me());
  const ball = useLoad((s) => s.ball(), 'ball');
  const apps = useLoad((s) => s.apps());
  const costs = useLoad((s) => s.costs());
  const { act, reopen } = useBallActions();
  const [selected, setSelected] = useState<string | null>(null);
  const [toast, setToast] = useState<{ id: string; text: string } | null>(null);

  const filter = route.query.get('app');
  const open = (ball ?? []).filter((item) => filter === null || item.appId === filter);
  const mine = me ? open.filter((item) => item.holder.id === me.id) : [];
  const others = me ? open.filter((item) => item.holder.id !== me.id) : [];
  const reading = (ball ?? []).find((item) => item.id === selected);

  const onAction = (item: BallItem, action: BallAction) => {
    void act(item.id, action);
    setToast({ id: item.id, text: `${action === 'primary' ? (item.primary ?? 'Erledigt') : DONE_TEXT[action]}: ${item.title}` });
    if (selected === item.id) setSelected(null);
  };

  return (
    <main className="mx-auto box-border flex max-w-[1360px] flex-col gap-4 px-8 pb-14 pt-6">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="m-0 text-[28px] font-[650] tracking-tight">Home</h1>
        <Badge tone="count" className="px-2.5 text-[13px]" title="Bei mir: du hast den Ball">
          {mine.length}
        </Badge>
        <Badge className="px-2.5 text-[13px]" title="Bei anderen">
          {others.length}
        </Badge>
        <span className="flex-1" />
        <AppFilter ball={ball ?? []} apps={apps?.map((a) => a.id) ?? []} current={filter} />
        {costs && (
          <a
            href={to('verwaltung/kosten')}
            title={`Kosten im Monat bis heute · Prognose ${money(costs.forecast, costs.currency)} · Budget ${money(costs.budget, costs.currency)}`}
            className="surface inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 text-[13px] font-semibold no-underline hover:bg-accent"
          >
            <Icon name="costs" size={14} strokeWidth={2.2} />
            {money(costs.monthToDate, costs.currency)}
          </a>
        )}
      </div>

      <Digest />

      {toast && (
        <div role="status" className="flex items-center gap-3 rounded-lg bg-foreground py-2 pl-3.5 pr-2 text-sm font-semibold text-background">
          <span className="flex-1">{toast.text}</span>
          <Button
            size="sm"
            className="bg-transparent text-inherit shadow-[inset_0_0_0_1px_currentColor] hover:bg-transparent hover:text-inherit"
            onClick={() => {
              void reopen(toast.id);
              setToast(null);
            }}
          >
            Rückgängig
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-start gap-5">
        <div className="flex min-w-0 flex-[999_1_620px] flex-col gap-3">
          <h2 className="mx-1 mb-0 mt-1 text-base font-bold">Bei mir</h2>
          {mine.map((item) => (
            <BallCard key={item.id} item={item} onAction={onAction} onOpen={() => setSelected(item.id)} />
          ))}
          {ball && mine.length === 0 && (
            <Card className="flex items-center gap-2.5 p-[18px] font-semibold text-ok">
              <Icon name="check" size={18} strokeWidth={2.4} />
              Nichts bei dir
            </Card>
          )}

          <h2 id="others-title" className="mx-1 mb-0 mt-2.5 text-base font-bold">
            Bei anderen
          </h2>
          <ul aria-labelledby="others-title" className="surface m-0 list-none overflow-hidden p-0">
            {others.map((item) => (
              <li key={item.id} className="border-b border-muted last:border-b-0">
                <button
                  type="button"
                  aria-pressed={selected === item.id}
                  onClick={() => setSelected(item.id)}
                  className={cn(
                    'flex min-h-[52px] w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3.5 py-1.5 text-left hover:bg-muted',
                    selected === item.id && 'bg-muted',
                  )}
                >
                  <Monogram name={item.appId ?? 'loopfactory'} />
                  <span className="min-w-0 flex-1 truncate font-semibold">{item.title}</span>
                  <HolderChip actor={item.holder} doing={item.doing ?? 'hat den Ball'} live={item.live ?? false} />
                  <span className="w-14 text-right text-xs text-muted-foreground">{ago(item.at).replace(/^vor /, '')}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>

        <aside aria-label="Seitenleiste" className="flex min-w-0 max-w-[420px] flex-[1_1_340px] flex-col gap-3">
          {reading && me && (
            <ReadingPane item={reading} mine={reading.holder.id === me.id} onClose={() => setSelected(null)} onAction={onAction} />
          )}
          <Agents />
        </aside>
      </div>
    </main>
  );
}

function AppFilter({ ball, apps, current }: { ball: readonly BallItem[]; apps: readonly string[]; current: string | null }) {
  const counts = apps
    .map((id) => ({ id, n: ball.filter((item) => item.appId === id).length }))
    .filter((app) => app.n > 0);
  const chip = (active: boolean) =>
    cn(
      'inline-flex min-h-8 items-center gap-1.5 rounded-full px-2.5 text-[13px] font-semibold no-underline',
      active ? 'bg-foreground text-background' : 'surface hover:bg-muted',
    );
  return (
    <nav aria-label="Nach App filtern" className="flex flex-wrap gap-1.5">
      <a href={to('')} aria-current={current === null ? 'true' : undefined} className={chip(current === null)}>
        Alle
      </a>
      {counts.map((app) => (
        <a key={app.id} href={to('', { app: app.id })} aria-current={current === app.id ? 'true' : undefined} className={chip(current === app.id)}>
          {app.id} <span className={current === app.id ? undefined : 'text-muted-foreground'}>{app.n}</span>
        </a>
      ))}
    </nav>
  );
}

function Digest() {
  const digest = useLoad((s) => s.digest());
  return (
    <section aria-label="Digest" title="Nur zur Info: hier hat niemand den Ball" className="flex flex-wrap items-center gap-2 text-[13px] font-semibold">
      <span className="font-bold text-muted-foreground">Digest</span>
      {digest?.map((entry) => (
        <span key={entry.id} title={entry.title} className="surface inline-flex items-center gap-1.5 rounded-full px-3 py-[5px]">
          <StatusDot health={entry.health} />
          {entry.text}
        </span>
      ))}
    </section>
  );
}

function BallCard({ item, onAction, onOpen }: { item: BallItem; onAction: (item: BallItem, action: BallAction) => void; onOpen: () => void }) {
  const fromAgent = item.from.kind === 'agent' && item.detail?.kind !== 'extension';
  return (
    <Card agent={fromAgent} className="flex flex-col gap-3 px-[18px] py-4" aria-labelledby={`ball-${item.id}`}>
      <div className="flex items-start gap-3">
        {item.detail?.kind === 'extension' && item.appId ? <Monogram name={item.appId} size="lg" /> : <Avatar actor={item.from} size="lg" />}
        <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {item.appId && (
              <Badge className="pl-[3px]">
                <Monogram name={item.appId} size="xs" />
                {item.appId}
              </Badge>
            )}
            <Badge tone={item.tag.tone} title={item.tag.title}>
              {item.tag.text}
            </Badge>
            <span className="text-muted-foreground">{ago(item.at)}</span>
            <span className="flex-1" />
            {item.unread && <span role="img" aria-label="neu" title="neu" className="size-[9px] rounded-full bg-primary" />}
          </div>
          <h3 id={`ball-${item.id}`} className="m-0 text-[17px] font-[650] leading-tight">
            <button type="button" onClick={onOpen} className="cursor-pointer border-0 bg-transparent p-0 text-left font-[inherit] hover:underline">
              {item.title}
            </button>
          </h3>
        </div>
      </div>
      {item.detail && (
        <div className="pl-[46px]">
          <Detail detail={item.detail} appId={item.appId} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5 pl-[46px]">
        <Actions item={item} onAction={onAction} />
      </div>
    </Card>
  );
}

function Actions({ item, onAction }: { item: BallItem; onAction: (item: BallItem, action: BallAction) => void }) {
  return (
    <>
      {item.primary &&
        (item.detail?.kind === 'transcript' ? (
          <Button variant="default" asChild>
            <a href={to('chat')}>{item.primary}</a>
          </Button>
        ) : (
          <Button variant="default" onClick={() => onAction(item, 'primary')}>
            {item.primary}
          </Button>
        ))}
      <Button title="Erledigt: verschwindet aus Home" onClick={() => onAction(item, 'done')}>
        ✓ Erledigt
      </Button>
      <Button title="Als Git-Issue anlegen" onClick={() => onAction(item, 'issue')}>
        → Issue
      </Button>
      <Button variant="ghost" onClick={() => onAction(item, 'ignore')}>
        Ignorieren
      </Button>
    </>
  );
}

function Detail({ detail, appId }: { detail: BallDetail; appId: string | null }) {
  switch (detail.kind) {
    case 'change':
      return (
        <div className="flex flex-wrap items-center gap-3">
          {detail.demo && appId && (
            <a
              href={to(`apps/${appId}/galerie`)}
              aria-label={`Demo-Video ansehen, ${detail.demo.duration}`}
              title="Demo-Video des Agenten"
              className="relative block h-[100px] w-[180px] flex-none overflow-hidden rounded-lg bg-foreground"
            >
              <span className="absolute left-3 right-12 top-3 h-[9px] rounded-[3px] bg-card opacity-25" />
              <span className="absolute bottom-3 left-3 h-4 w-16 rounded-[5px] bg-primary" />
              <span className="absolute left-[72px] top-8 flex size-[34px] items-center justify-center rounded-full bg-card text-foreground">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M7 4v16l13-8z" />
                </svg>
              </span>
              <span className="absolute bottom-1.5 right-2 font-mono text-[11px] text-card">{detail.demo.duration}</span>
            </a>
          )}
          <div className="flex flex-col gap-2">
            {detail.sandbox && (
              <a
                href={detail.sandbox.url}
                title={`Sandbox mit dem Stand dieses PR · ${endsIn(detail.sandbox.expiresAt)}`}
                className="inline-flex min-h-8 items-center gap-1 rounded-full bg-accent px-2.5 font-mono text-[13px] font-semibold text-accent-foreground no-underline"
              >
                {new URL(detail.sandbox.url).host}
                <Icon name="external" size={12} strokeWidth={2.2} />
              </a>
            )}
            <span className="flex gap-1.5">
              <Badge tone={detail.ci.passed === detail.ci.total ? 'ok' : 'bad'} title="CI">
                {detail.ci.passed === detail.ci.total ? '✓' : '✗'} {detail.ci.passed}/{detail.ci.total}
              </Badge>
              <Badge className="font-mono">
                #{detail.pr} · {detail.sha}
              </Badge>
            </span>
          </div>
        </div>
      );
    case 'extension':
      return (
        <div className="flex flex-wrap gap-2">
          {detail.contributes.map((part) => (
            <Badge key={part} className="rounded-lg bg-transparent px-2.5 py-1.5 text-[13px] outline-1 -outline-offset-1 outline-dashed outline-muted-foreground">
              {part}
            </Badge>
          ))}
          <Badge tone="ok" className="rounded-lg px-2.5 py-1.5 text-[13px]">
            {detail.permissions}
          </Badge>
        </div>
      );
    case 'access-review':
      return (
        <ul className="m-0 list-none overflow-hidden rounded-lg bg-card p-0">
          {detail.grants.map((grant) => (
            <li key={grant.actor.id + grant.right} className="flex min-h-12 items-center gap-2.5 border-b border-muted py-1 pl-3 pr-1.5 text-sm last:border-b-0">
              <Avatar actor={grant.actor} size="sm" />
              <span className="min-w-0 flex-1">
                <strong className="font-[650]">{grant.actor.name}</strong> · {grant.right}
              </span>
              <span className="text-[13px] text-muted-foreground">{grant.lastUsedAt ? ago(grant.lastUsedAt) : 'nie'}</span>
              <Button size="sm" title="Auf Lesen reduzieren">
                Reduzieren
              </Button>
            </li>
          ))}
        </ul>
      );
    case 'transcript':
      return (
        <div className="flex flex-wrap gap-1.5">
          {detail.suggestions.map((s) => (
            <Badge key={s} className="px-2.5 py-1 text-[13px]">
              {s}
            </Badge>
          ))}
        </div>
      );
  }
}

function ReadingPane({
  item,
  mine,
  onClose,
  onAction,
}: {
  item: BallItem;
  mine: boolean;
  onClose: () => void;
  onAction: (item: BallItem, action: BallAction) => void;
}) {
  return (
    <section aria-labelledby="reading-title" className="surface flex flex-col gap-3 p-5">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {item.appId && <Badge>{item.appId}</Badge>}
        <Badge tone={item.tag.tone}>{item.tag.text}</Badge>
        <span className="text-muted-foreground">{ago(item.at)}</span>
        <span className="flex-1" />
        <Button variant="ghost" size="icon" className="size-8" aria-label="Lesebereich schließen" onClick={onClose}>
          <Icon name="close" />
        </Button>
      </div>
      <h2 id="reading-title" className="m-0 text-[19px] font-[650] leading-tight">
        {item.title}
      </h2>
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
        <span>von {item.from.name}</span>
        <span aria-hidden="true">·</span>
        <span>Ball bei</span>
        <HolderChip actor={item.holder} doing={mine ? 'dir' : (item.doing ?? 'hat den Ball')} live={item.live ?? false} />
      </div>
      <p className="m-0">{item.summary}</p>
      <div className="flex flex-wrap gap-1.5">
        {mine ? (
          <Actions item={item} onAction={onAction} />
        ) : (
          <Button variant="default" asChild>
            <a href={to('chat', { frage: `Wie steht es um „${item.title}“?` })}>Frag den Agenten</a>
          </Button>
        )}
      </div>
    </section>
  );
}

function Agents() {
  const agents = useLoad((s) => s.agents());
  return (
    <section aria-labelledby="agents-title" className="surface flex flex-col gap-1 px-[18px] py-4">
      <h2 id="agents-title" className="m-0 mb-1.5 text-[15px] font-bold">
        Agenten
      </h2>
      <ul className="m-0 list-none p-0">
        {agents?.map((a) => (
          <li key={a.agent.id} className="flex min-h-10 items-center gap-2.5 text-sm">
            <Avatar actor={a.agent} />
            <span className="flex-1">
              <strong className="font-[650]">{a.agent.name}</strong> <span className="text-muted-foreground">· {a.where}</span>
            </span>
            <span
              role="img"
              aria-label={a.state}
              title={a.state}
              className={cn(
                'size-[9px] rounded-full',
                a.working ? 'lf-live bg-agent shadow-[0_0_0_3px_var(--agent-soft)]' : 'bg-muted-foreground shadow-[0_0_0_3px_var(--muted)]',
              )}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
