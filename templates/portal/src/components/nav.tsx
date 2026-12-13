import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLoad } from '@/data/source';
import { money } from '@/lib/time';
import { cn } from '@/lib/utils';
import { navigate, to } from '@/router';
import { Icon, type IconName } from './icons';
import { Avatar } from './people';
import { Badge } from './ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

export type Section = 'home' | 'chat' | 'apps' | 'verwaltung';

const CORE: readonly { id: Section; label: string; icon: IconName; href: string }[] = [
  { id: 'home', label: 'Home', icon: 'home', href: to('') },
  { id: 'chat', label: 'Chat', icon: 'chat', href: to('chat') },
  { id: 'apps', label: 'Apps', icon: 'apps', href: to('apps') },
];

/** Top navigation: Home · Chat · Apps, "Frag den Agenten", the gear for Verwaltung. */
export function Nav({ active, admin = true }: { active: Section; admin?: boolean }) {
  const me = useLoad((s) => s.me());
  const ball = useLoad((s) => s.ball(), 'ball');
  const costs = useLoad((s) => s.costs());
  const mine = ball && me ? ball.filter((item) => item.holder.id === me.id).length : 0;
  const ask = useRef<HTMLInputElement>(null);
  const [question, setQuestion] = useState('');

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        ask.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (question.trim() === '') return;
    navigate(to('chat', { frage: question.trim() }));
    setQuestion('');
  };

  return (
    <nav
      aria-label="Hauptnavigation"
      className="relative z-20 flex min-h-16 w-full flex-wrap items-center gap-1 border-b border-border bg-card px-6 py-2"
    >
      <a href={to('')} className="inline-flex items-center gap-2.5 pr-4 no-underline">
        <span className="flex size-[30px] items-center justify-center rounded-[10px] bg-primary text-primary-foreground">
          <Icon name="logo" size={18} strokeWidth={2.4} />
        </span>
        <span className="text-base font-[650] tracking-tight">loopfactory</span>
      </a>
      {CORE.map((link) => {
        const current = link.id === active;
        return (
          <a
            key={link.id}
            href={link.href}
            aria-current={current ? 'page' : undefined}
            className={cn(
              'inline-flex min-h-10 items-center gap-[7px] rounded-full px-3 text-sm font-semibold no-underline',
              current ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-muted',
            )}
          >
            <Icon name={link.icon} />
            {link.label}
            {link.id === 'home' && mine > 0 && (
              <Badge tone="count" className="px-[5px] py-0 text-[11px]" title="Bei mir: du hast den Ball">
                {mine}
              </Badge>
            )}
          </a>
        );
      })}
      <span className="flex-1" />
      <form role="search" onSubmit={submit} className="min-w-40 flex-[0_1_280px]">
        <label className="flex min-h-10 items-center gap-2 rounded-full bg-muted pl-3 pr-1.5 text-sm text-muted-foreground">
          <Icon name="sparkle" />
          <span className="sr-only">Frag den Agenten</span>
          <input
            ref={ask}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="Frag den Agenten"
            className="min-w-0 flex-1 border-0 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
          />
          <kbd className="rounded-md bg-card px-1.5 py-0.5 text-[11px] font-bold" aria-hidden="true">
            ⌘K
          </kbd>
        </label>
      </form>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Verwaltung"
          title="Verwaltung: Kosten, Secrets, Team & Zugriff"
          className={cn(
            'relative ml-1 flex size-10 cursor-pointer items-center justify-center rounded-full border-0 hover:bg-muted data-[state=open]:bg-accent data-[state=open]:text-accent-foreground',
            active === 'verwaltung' ? 'bg-accent text-accent-foreground' : 'bg-transparent text-foreground',
          )}
        >
          <Icon name="gear" size={18} />
          <span aria-hidden="true" className="absolute right-1.5 top-1.5 size-2 rounded-full bg-warn shadow-[0_0_0_2px_var(--card)]" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-70">
          <DropdownMenuLabel>Verwaltung</DropdownMenuLabel>
          <DropdownMenuItem asChild>
            <a href={to('verwaltung/kosten')}>
              <Icon name="costs" />
              <span className="flex-1">Kosten</span>
              {costs && <span className="text-[13px] text-muted-foreground">{money(costs.monthToDate, costs.currency)}</span>}
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={to('verwaltung/secrets')}>
              <Icon name="key" />
              <span className="flex-1">Secrets</span>
              <Badge tone="warn" title="1 Secret läuft in 9 Tagen ab">
                1
              </Badge>
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={to('verwaltung/team')}>
              <Icon name="team" />
              <span className="flex-1">Team &amp; Zugriff</span>
              <Badge tone="warn" title="3 Rechte seit 60 Tagen ungenutzt">
                3
              </Badge>
            </a>
          </DropdownMenuItem>
          {admin && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <a href={to('verwaltung/plattform')} title="Knoten, Cluster, Flux · nur Plattform-Admins">
                  <Icon name="server" />
                  <span className="flex-1">Plattform</span>
                  <Badge tone="line">Admin</Badge>
                </a>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {me && <Avatar actor={me} size="lg" className="ml-1.5" />}
    </nav>
  );
}
