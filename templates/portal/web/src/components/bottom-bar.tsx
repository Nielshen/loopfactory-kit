/**
 * The phone's navigation (plan section 3.5, owner Q9): under 640 px a bar
 * at the bottom, in thumb reach, replaces the top entries: Offen with its
 * count, Projekte, Chat, and Mehr for the rest. Each item is there only
 * when the session's features switch it on.
 */
import { useSyncExternalStore } from 'react';
import type { Session } from '@/api/gen';
import { cn } from '@/lib/utils';
import { chatRoute, entries, entryHref } from '@/navigation';
import { hasFeature } from '@/resources';
import { href, type Route } from '@/router';
import { t } from '@/text';
import { Icon, type IconName } from './icons';
import { useMineCount } from './nav';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu';

/** Tailwind's `sm` breakpoint: below it is a phone. */
export const PHONE_QUERY = '(width < 40rem)';

function subscribeMedia(listener: () => void): () => void {
  const list = window.matchMedia(PHONE_QUERY);
  list.addEventListener('change', listener);
  window.addEventListener('resize', listener);
  return () => {
    list.removeEventListener('change', listener);
    window.removeEventListener('resize', listener);
  };
}

/** Whether the viewport is a phone's. */
export function usePhone(): boolean {
  return useSyncExternalStore(subscribeMedia, () => window.matchMedia(PHONE_QUERY).matches);
}

const item =
  'relative flex min-h-14 min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 border-0 bg-transparent px-1 text-[11px] font-semibold no-underline';

function Item({ label, icon, target, current, count }: { label: string; icon: IconName; target: string; current: boolean; count?: number }) {
  return (
    <li className="flex min-w-0 flex-1">
      <a
        href={target}
        aria-current={current ? 'page' : undefined}
        className={cn(item, current ? 'text-primary shadow-[inset_0_3px_0_var(--primary)]' : 'text-muted-foreground')}
      >
        <Icon name={icon} size={20} />
        <span>{label}</span>
        {count !== undefined && count > 0 && (
          <span className="absolute left-1/2 top-1.5 ml-1.5 min-w-[18px] rounded-full bg-primary px-1 text-center text-[11px] leading-[18px] text-primary-foreground">
            {count}
            <span className="sr-only">{t('shell.withYou')}</span>
          </span>
        )}
      </a>
    </li>
  );
}

/** The bottom bar, rendered only on a phone so a screen reader meets one navigation. */
export function BottomBar({ route, session, onPalette }: { route: Route; session: Session; onPalette: () => void }) {
  const phone = usePhone();
  const chat = hasFeature(session, 'chat');
  const offen = chat && hasFeature(session, 'offen');
  const mine = useMineCount(phone && offen);
  if (!phone) return null;
  const projects = hasFeature(session, 'projects');
  const more = entries('top', session.features).filter((e) => e.id !== 'chat' && e.id !== 'projekte');
  const admin = entries('verwaltung', session.features);
  const inMore = route.name === 'entry' || route.name === 'admin';
  return (
    <nav
      aria-label={t('shell.quickNav')}
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] sm:hidden"
    >
      <ul className="m-0 flex list-none p-0">
        {offen && <Item label={t('chat.offen.title')} icon="inbox" target={href({ name: 'offen' })} current={route.name === 'offen' || route.name === 'chat'} count={mine} />}
        {projects && <Item label={t('projects.title')} icon="apps" target={href({ name: 'projects' })} current={route.name === 'projects' || route.name === 'project'} />}
        {chat && <Item label={t('chat.start.title')} icon="chat" target={href(chatRoute())} current={route.name === 'channel' || (!offen && route.name === 'chat')} />}
        <li className="flex min-w-0 flex-1">
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(item, inMore ? 'text-primary shadow-[inset_0_3px_0_var(--primary)]' : 'text-muted-foreground')}>
              <Icon name="more" size={20} strokeWidth={3.2} />
              <span>{t('shell.more')}</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" className="w-64">
              <DropdownMenuItem onSelect={onPalette}>
                <Icon name="search" />
                <span className="flex-1">{t('shell.goTo')}</span>
              </DropdownMenuItem>
              {more.map((entry) => (
                <DropdownMenuItem key={entry.id} asChild>
                  <a href={entryHref(entry)}>
                    <Icon name={entry.icon} />
                    <span className="flex-1">{entry.label}</span>
                  </a>
                </DropdownMenuItem>
              ))}
              {admin.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>{t('shell.admin')}</DropdownMenuLabel>
                  {admin.map((entry) => (
                    <DropdownMenuItem key={entry.id} asChild>
                      <a href={entryHref(entry)}>
                        <Icon name={entry.icon} />
                        <span className="flex-1">{entry.label}</span>
                      </a>
                    </DropdownMenuItem>
                  ))}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </li>
      </ul>
    </nav>
  );
}
