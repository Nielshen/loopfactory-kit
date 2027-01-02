import type { Session } from '@/api/gen';
import { BRAND, type Brand } from '@/brand';
import { t } from '@/text';
import { cn } from '@/lib/utils';
import { entries, entryHref } from '@/navigation';
import { hasFeature, useOffen } from '@/resources';
import { isApple, keyCaps } from '@/lib/keys';
import { AccountMenu } from './account';
import { Icon } from './icons';
import { Badge } from './ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from './ui/dropdown-menu';

/** How many Offen items have the ball with me; 0 while unknown. */
export function useMineCount(enabled = true): number {
  const offen = useOffen(enabled);
  return offen.data?.items.filter((item) => item.mine).length ?? 0;
}

/** What waits on me, as the Chat entry's badge. */
function MineCount() {
  const mine = useMineCount();
  if (mine === 0) return null;
  return (
    <Badge tone="count" className="px-[5px] py-0 text-[11px]" title={t('shell.mineCount')}>
      {mine}
    </Badge>
  );
}

/** Opens the palette; shows its keys from the tablet up. */
function PaletteButton({ onPalette }: { onPalette: () => void }) {
  const caps = keyCaps('mod+k', isApple());
  return (
    <button
      type="button"
      onClick={onPalette}
      aria-keyshortcuts="Meta+K Control+K"
      title={t('shell.paletteTitle')}
      className="ml-1 inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full border-0 bg-muted px-3 text-sm font-semibold text-muted-foreground hover:text-foreground max-sm:size-10 max-sm:justify-center max-sm:px-0"
    >
      <Icon name="search" />
      <span className="max-sm:sr-only">{t('shell.goTo')}</span>
      <span aria-hidden="true" className="hidden items-center gap-0.5 md:inline-flex">
        {caps.map((cap) => (
          <kbd key={cap} className="key-cap h-5 min-w-5 px-1 text-[11px]">
            {cap}
          </kbd>
        ))}
      </span>
    </button>
  );
}

/** The mark beside the name, which says the same: a reader skips it. */
export function BrandMark({ mark }: { mark: Brand['mark'] }) {
  if (typeof mark === 'object') return <img src={mark.file} alt="" width={30} height={30} className="size-[30px] flex-none object-contain" />;
  return (
    <span className="flex size-[30px] items-center justify-center rounded-[10px] bg-primary text-primary-foreground">
      <Icon name={mark} size={18} strokeWidth={2.4} />
    </span>
  );
}

/**
 * Top navigation: the entries the session's features switch on, the gear
 * for Verwaltung when it holds any, the palette and the account. On a
 * phone the entries and the gear move to the bottom bar.
 */
export function Nav({ active, session, onPalette }: { active: string; session: Session; onPalette: () => void }) {
  const top = entries('top', session.features);
  const admin = entries('verwaltung', session.features);
  const offen = hasFeature(session, 'offen');

  return (
    <nav
      aria-label={t('shell.mainNav')}
      className="relative z-20 flex min-h-14 w-full items-center gap-1 border-b border-border bg-card px-3 py-2 md:min-h-16 md:px-6"
    >
      <a href="/" className="inline-flex items-center gap-2.5 pr-4 no-underline" aria-label={t('shell.home', BRAND.name)}>
        <BrandMark mark={BRAND.mark} />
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
              'inline-flex min-h-10 items-center gap-[7px] rounded-full px-3 text-sm font-semibold no-underline max-sm:hidden',
              current ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-muted',
            )}
          >
            <Icon name={entry.icon} />
            <span>{entry.label}</span>
            {entry.id === 'chat' && offen && <MineCount />}
          </a>
        );
      })}
      <span className="flex-1" />
      <PaletteButton onPalette={onPalette} />
      {admin.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={t('shell.admin')}
            title={t('shell.adminTitle', admin.map((e) => e.label).join(', '))}
            className={cn(
              'relative ml-1 flex size-10 cursor-pointer items-center justify-center rounded-full border-0 hover:bg-muted data-[state=open]:bg-accent data-[state=open]:text-accent-foreground max-sm:hidden',
              active === 'verwaltung' ? 'bg-accent text-accent-foreground' : 'bg-transparent text-foreground',
            )}
          >
            <Icon name="gear" size={18} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuLabel>{t('shell.admin')}</DropdownMenuLabel>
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
