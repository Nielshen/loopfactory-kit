import type { Session } from '@/api/gen';
import { BRAND } from '@/brand';
import { cn } from '@/lib/utils';
import { entries, entryHref } from '@/navigation';
import { hasFeature, useOffen } from '@/resources';
import { to } from '@/router';
import { AccountMenu } from './account';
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

/** What waits on me, as the Chat entry's badge. */
function MineCount() {
  const offen = useOffen();
  const mine = offen.data?.items.filter((item) => item.mine).length ?? 0;
  if (mine === 0) return null;
  return (
    <Badge tone="count" className="px-[5px] py-0 text-[11px]" title="Bei mir: du hast den Ball">
      {mine}
    </Badge>
  );
}

/**
 * Top navigation: the entries the session's features switch on, the gear
 * for Verwaltung when it holds any, and the account. On a phone it
 * collapses to icons.
 */
export function Nav({ active, session }: { active: string; session: Session }) {
  const top = entries('top', session.features);
  const admin = entries('verwaltung', session.features);
  const offen = hasFeature(session, 'offen');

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
            {entry.id === 'chat' && offen && <MineCount />}
          </a>
        );
      })}
      <span className="flex-1" />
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
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuLabel>Verwaltung</DropdownMenuLabel>
            {admin.map((entry) => (
              <DropdownMenuItem key={entry.id} asChild>
                <a href={entryHref(entry)} title={entry.summary}>
                  <Icon name={entry.icon} />
                  <span className="flex-1">{entry.label}</span>
                </a>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <AccountMenu session={session} />
    </nav>
  );
}
