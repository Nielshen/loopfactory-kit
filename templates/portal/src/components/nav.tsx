import { useEffect, useRef, useState, type FormEvent } from 'react';
import { BRAND } from '@/brand';
import { useCan, useLoad } from '@/data/source';
import { money } from '@/lib/time';
import { cn } from '@/lib/utils';
import { entries, entryHref, type NavEntry } from '@/navigation';
import { navigate, to } from '@/router';
import { AccountMenu, type DemoAccounts } from './account';
import { Icon } from './icons';
import { Badge } from './ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from './ui/dropdown-menu';

/** The first tab stop: jumps past the navigation to the screen. */
function SkipLink() {
  const skip = () => {
    const main = document.querySelector('main');
    if (main === null) return;
    main.setAttribute('tabindex', '-1');
    main.focus();
  };
  return (
    <button
      type="button"
      onClick={skip}
      className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:border-0 focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-primary-foreground"
    >
      Zum Inhalt springen
    </button>
  );
}

/** What waits behind a Verwaltung entry, as a small badge. */
function EntryHint({ entry, hints, monthToDate }: { entry: NavEntry; hints: { secrets: number; access: number } | undefined; monthToDate: string | undefined }) {
  if (entry.id === 'kosten' && monthToDate !== undefined) return <span className="text-[13px] text-muted-foreground">{monthToDate}</span>;
  if (entry.id === 'secrets' && hints && hints.secrets > 0) {
    return (
      <Badge tone="warn" title={`${hints.secrets} Secret läuft bald ab`}>
        {hints.secrets}
      </Badge>
    );
  }
  if (entry.id === 'team' && hints && hints.access > 0) {
    return (
      <Badge tone="warn" title={`${hints.access} Recht lange ungenutzt`}>
        {hints.access}
      </Badge>
    );
  }
  return null;
}

/**
 * Top navigation: Chat · Projekte plus whatever is switched on, search or ask
 * the agent (⌘K), the gear for Verwaltung and the account. Each entry shows
 * only when the session's roles allow it. On a phone it collapses to icons.
 */
export function Nav({ active, demo, signOut }: { active: string; demo?: DemoAccounts | undefined; signOut?: (() => void) | undefined }) {
  const allowed = useCan();
  const me = useLoad((s) => s.me(), 'me');
  const ball = useLoad((s) => s.ball(), 'ball');
  const glance = useLoad((s) => s.glance(), 'glance');
  const showCosts = allowed('costs.view');
  const costs = useLoad((s) => (showCosts ? s.costs() : Promise.resolve(undefined)), `costs:${showCosts}`);
  const mine = ball && me ? ball.filter((item) => item.holder.id === me.id).length : 0;
  const ask = useRef<HTMLInputElement>(null);
  const [question, setQuestion] = useState('');
  const top = entries('top', allowed);
  const admin = entries('verwaltung', allowed);
  // Unused rights are for those who can reduce them.
  const hints = glance && { secrets: glance.hints.secrets, access: allowed('team.manage') ? glance.hints.access : 0 };
  const waiting = admin.some((e) => (e.id === 'secrets' && (hints?.secrets ?? 0) > 0) || (e.id === 'team' && (hints?.access ?? 0) > 0));
  const monthToDate = costs ? money(costs.monthToDate, costs.currency) : undefined;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        ask.current?.focus();
        ask.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (question.trim() === '') return;
    navigate(to('chat/dm-dev-agent', { frage: question.trim() }));
    setQuestion('');
  };

  return (
    <nav
      aria-label="Hauptnavigation"
      className="relative z-20 flex min-h-14 w-full items-center gap-1 border-b border-border bg-card px-3 py-2 md:min-h-16 md:px-6"
    >
      <SkipLink />
      <a href={to('')} className="inline-flex items-center gap-2.5 pr-4 no-underline" aria-label={`${BRAND.name}: zum Start`}>
        <span className="flex size-[30px] items-center justify-center rounded-[10px] bg-primary text-primary-foreground">
          <Icon name={BRAND.mark} size={18} strokeWidth={2.4} />
        </span>
        <span className="text-base font-[650] tracking-tight max-sm:sr-only">{BRAND.name}</span>
      </a>
      {top.map((entry) => {
        const current = entry.id === active;
        return (
          <a
            key={entry.id}
            href={entryHref(entry)}
            title={entry.summary}
            aria-current={current ? 'page' : undefined}
            className={cn(
              'inline-flex min-h-10 items-center gap-[7px] rounded-full px-3 text-sm font-semibold no-underline',
              current ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-muted',
            )}
          >
            <Icon name={entry.icon} />
            <span className="max-sm:sr-only">{entry.label}</span>
            {entry.id === 'chat' && mine > 0 && (
              <Badge tone="count" className="px-[5px] py-0 text-[11px]" title="Bei mir: du hast den Ball">
                {mine}
              </Badge>
            )}
          </a>
        );
      })}
      <span className="flex-1" />
      <form role="search" onSubmit={submit} className="min-w-40 flex-[0_1_280px] max-md:hidden">
        <label className="flex min-h-10 items-center gap-2 rounded-full bg-muted pl-3 pr-1.5 text-sm text-muted-foreground">
          <Icon name="search" />
          <span className="sr-only">Suchen oder Agent fragen</span>
          <input
            ref={ask}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setQuestion('');
                event.currentTarget.blur();
              }
            }}
            placeholder="Suchen oder Agent fragen"
            aria-keyshortcuts="Meta+K Control+K"
            className="min-w-0 flex-1 border-0 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
          />
          <kbd className="rounded-md bg-card px-1.5 py-0.5 text-[11px] font-bold" aria-hidden="true">
            ⌘K
          </kbd>
        </label>
      </form>
      {admin.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Verwaltung"
            title={`Verwaltung: ${admin.map((e) => e.label).join(', ')}`}
            className={cn(
              'relative ml-1 flex size-10 cursor-pointer items-center justify-center rounded-full border-0 hover:bg-muted data-[state=open]:bg-accent data-[state=open]:text-accent-foreground',
              active === 'verwaltung' ? 'bg-accent text-accent-foreground' : 'bg-transparent text-foreground',
            )}
          >
            <Icon name="gear" size={18} />
            {waiting && <span aria-hidden="true" className="absolute right-1.5 top-1.5 size-2 rounded-full bg-warn shadow-[0_0_0_2px_var(--card)]" />}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuLabel>Verwaltung</DropdownMenuLabel>
            {admin.map((entry) => (
              <DropdownMenuItem key={entry.id} asChild>
                <a href={entryHref(entry)} title={entry.summary}>
                  <Icon name={entry.icon} />
                  <span className="flex-1">{entry.label}</span>
                  <EntryHint entry={entry} hints={hints} monthToDate={monthToDate} />
                </a>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <AccountMenu demo={demo} signOut={signOut} />
    </nav>
  );
}
