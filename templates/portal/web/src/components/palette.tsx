/**
 * ⌘K: go to a section, a project, a channel or a project's tab. The APG
 * combobox pattern with a listbox popup: focus stays in the input, the
 * arrows move `aria-activedescendant` through the options, Enter opens
 * the active one, Escape closes. Loaded on the first use (`console.tsx`),
 * so it costs the first screen nothing. Later: actions and "Agent fragen".
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Channel, Project, Session } from '@/api/gen';
import { cn } from '@/lib/utils';
import { entries, entryHref } from '@/navigation';
import { hasFeature, useChannels, useProjects } from '@/resources';
import { href } from '@/router';
import { tabHref, tabsFor } from '@/screens/projects/project';
import { t } from '@/text/lazy';
import { Icon, type IconName } from './icons';

export type PaletteGroup = 'areas' | 'projects' | 'channels' | 'tabs';

export interface PaletteItem {
  readonly id: string;
  readonly group: PaletteGroup;
  readonly label: string;
  /** What it is, in a word: shown beside the label and searched. */
  readonly hint: string;
  readonly icon: IconName;
  readonly target: string;
  /** Searched, never shown: the route segment, such as `ueberblick`. */
  readonly keywords?: string;
}

const GROUPS: readonly PaletteGroup[] = ['areas', 'projects', 'channels', 'tabs'];

/** Everything the session can go to, in the order the palette lists it. */
export function paletteItems(session: Session, projects: readonly Project[], channels: readonly Channel[]): PaletteItem[] {
  const items: PaletteItem[] = [];
  const chat = hasFeature(session, 'chat');
  if (chat && hasFeature(session, 'offen')) {
    items.push({ id: 'offen', group: 'areas', label: t('chat.offen.title'), hint: t('palette.hints.chat'), icon: 'inbox', target: href({ name: 'offen' }) });
  }
  for (const entry of entries('top', session.features)) {
    items.push({ id: `top-${entry.id}`, group: 'areas', label: entry.label, hint: t('palette.hints.area'), icon: entry.icon, target: entryHref(entry), keywords: entry.id });
  }
  for (const entry of entries('verwaltung', session.features)) {
    items.push({ id: `admin-${entry.id}`, group: 'areas', label: entry.label, hint: t('shell.admin'), icon: entry.icon, target: entryHref(entry), keywords: entry.id });
  }
  const withProjects = hasFeature(session, 'projects');
  if (withProjects) {
    for (const p of projects) {
      items.push({
        id: `project-${p.id}`,
        group: 'projects',
        label: p.name,
        hint: p.kind === 'platform' ? t('palette.hints.platform') : t('palette.hints.app'),
        icon: p.kind === 'platform' ? 'server' : 'apps',
        target: href({ name: 'project', project: p.id, tab: 'ueberblick' }),
        keywords: p.id,
      });
    }
  }
  if (chat) {
    for (const c of channels) {
      items.push({ id: `channel-${c.id}`, group: 'channels', label: `# ${c.name}`, hint: t('palette.hints.channel'), icon: 'chat', target: href({ name: 'channel', channel: c.id }), keywords: c.id });
    }
  }
  if (withProjects) {
    // Überblick is the project itself; the other tabs are places of their own.
    const tabs = tabsFor(session).filter((tab) => tab.id !== 'ueberblick');
    for (const p of projects) {
      for (const tab of tabs) {
        items.push({ id: `tab-${p.id}-${tab.id}`, group: 'tabs', label: `${p.name} › ${tab.label}`, hint: t('palette.hints.tab'), icon: tab.icon, target: tabHref(p.id, tab.id), keywords: `${p.id} ${tab.id}` });
      }
    }
  }
  return items;
}

/** Lower case, without accents and ß as ss: `Überblick` is `uberblick`, `Größe` is `grosse`. */
function bare(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/ß/g, 'ss');
}

/** What is searched: the bare text and its spelling with ae, oe, ue and ss. */
function haystack(text: string): string {
  const lower = text.toLowerCase();
  return `${bare(text)} ${lower.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')}`;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The items every word of `query` is found in, groups kept in their
 * order; within a group, a label that starts with the first word comes
 * first, then one with a word that does.
 */
export function search(items: readonly PaletteItem[], query: string): PaletteItem[] {
  const terms = bare(query).split(/\s+/).filter(Boolean);
  const first = terms[0];
  if (first === undefined) return [...items];
  const wordStart = new RegExp(`(^|[\\s›#-])${escape(first)}`);
  const rank = (item: PaletteItem) => {
    const label = haystack(item.label.replace(/^# /, ''));
    if (label.startsWith(first)) return 0;
    return wordStart.test(label) ? 1 : 2;
  };
  const found = items.filter((item) => {
    const text = haystack(`${item.label} ${item.hint} ${item.keywords ?? ''}`);
    return terms.every((term) => text.includes(term));
  });
  return GROUPS.flatMap((group) =>
    found
      .filter((item) => item.group === group)
      .map((item, at) => ({ item, at, rank: rank(item) }))
      .sort((a, b) => a.rank - b.rank || a.at - b.at)
      .map(({ item }) => item),
  );
}

export interface PaletteProps {
  readonly session: Session;
  /** Goes to a target and closes the palette. */
  readonly onChoose: (target: string) => void;
  readonly onClose: () => void;
}

export function Palette({ session, onChoose, onClose }: PaletteProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const chose = useRef(false);
  const base = useId();
  const channels = useChannels(hasFeature(session, 'chat'));
  const projects = useProjects(hasFeature(session, 'projects'));
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const all = useMemo(
    () => paletteItems(session, projects.data?.items ?? [], channels.data?.items ?? []),
    [session, projects.data, channels.data],
  );
  const found = useMemo(() => search(all, query), [all, query]);
  const current = found.length === 0 ? -1 : Math.min(active, found.length - 1);
  const optionId = (at: number) => `${base}-option-${at}`;
  const listId = `${base}-list`;

  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    if (element !== null && !element.open) element.showModal();
    input.current?.focus();
    return () => {
      if (element?.open) element.close();
      // Back where the user was, unless the palette took them somewhere.
      if (!chose.current && opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    if (current < 0) return;
    const option = document.getElementById(optionId(current));
    option?.scrollIntoView?.({ block: 'nearest' });
  });

  const choose = (item: PaletteItem | undefined) => {
    if (item === undefined) return;
    chose.current = true;
    onChoose(item.target);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const count = found.length;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (count > 0) setActive((current + 1) % count);
        break;
      case 'ArrowUp':
        event.preventDefault();
        if (count > 0) setActive((current - 1 + count) % count);
        break;
      case 'PageDown':
        event.preventDefault();
        if (count > 0) setActive(Math.min(current + 8, count - 1));
        break;
      case 'PageUp':
        event.preventDefault();
        if (count > 0) setActive(Math.max(current - 8, 0));
        break;
      case 'Enter':
        event.preventDefault();
        choose(found[current]);
        break;
      case 'Escape':
        event.preventDefault();
        onClose();
        break;
      default:
        break;
    }
  };

  const loading = (hasFeature(session, 'projects') && projects.data === undefined && projects.error === null) || (hasFeature(session, 'chat') && channels.data === undefined && channels.error === null);
  let index = -1;

  return (
    <dialog
      ref={dialog}
      aria-label={t('palette.label')}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog itself.
        if (event.target === dialog.current) onClose();
      }}
      className="mx-auto mb-auto mt-[12vh] w-[min(600px,calc(100vw-24px))] overflow-hidden rounded-[var(--radius-card)] border-0 bg-popover p-0 text-popover-foreground shadow-[var(--shadow-popover)] outline outline-1 -outline-offset-1 outline-border backdrop:bg-foreground/25 max-sm:mt-3"
    >
      <div className="flex items-center gap-3 border-b border-border px-4">
        <span className="text-muted-foreground">
          <Icon name="search" size={18} />
        </span>
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label={t('palette.label')}
          aria-expanded={found.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={current < 0 ? undefined : optionId(current)}
          autoComplete="off"
          spellCheck={false}
          placeholder={t('palette.placeholder')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          className="min-h-14 min-w-0 flex-1 border-0 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground"
        />
        <button
          type="button"
          onClick={onClose}
          // The name holds what the button shows, "Esc" (WCAG 2.5.3 Label in Name).
          aria-label={t('palette.closeName')}
          title={t('palette.closeTitle')}
          className="key-cap cursor-pointer border-0 max-sm:size-10 max-sm:rounded-full max-sm:bg-transparent max-sm:shadow-none"
        >
          <span className="max-sm:hidden">{t('palette.esc')}</span>
          <span className="sm:hidden">
            <Icon name="close" />
          </span>
        </button>
      </div>
      <div id={listId} role="listbox" aria-label={t('palette.targets')} className="max-h-[min(56vh,480px)] overflow-y-auto p-1.5">
        {GROUPS.map((group) => {
          const inGroup = found.filter((item) => item.group === group);
          if (inGroup.length === 0) return null;
          const labelId = `${base}-${group}`;
          return (
            <div key={group} role="group" aria-labelledby={labelId}>
              <div id={labelId} role="presentation" className="px-2.5 pb-1 pt-2.5 text-xs font-bold text-muted-foreground">
                {t(`palette.groups.${group}`)}
              </div>
              {inGroup.map((item) => {
                index += 1;
                const at = index;
                const selected = at === current;
                return (
                  <div
                    key={item.id}
                    id={optionId(at)}
                    role="option"
                    aria-selected={selected}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => {
                      if (!selected) setActive(at);
                    }}
                    onClick={() => choose(item)}
                    className={cn(
                      'flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-sm font-semibold',
                      selected ? 'bg-accent text-accent-foreground' : 'text-foreground',
                    )}
                  >
                    <span className={selected ? 'text-accent-foreground' : 'text-muted-foreground'}>
                      <Icon name={item.icon} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    <span className="flex-none text-xs font-medium text-muted-foreground">{item.hint}</span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {found.length === 0 && (
        <p className="m-0 px-4 pb-4 pt-1 text-sm text-muted-foreground">{loading ? t('shell.loading') : t('palette.nothing', query.trim())}</p>
      )}
      <p role="status" className="sr-only">
        {loading ? '' : t('palette.found', found.length)}
      </p>
    </dialog>
  );
}

export default Palette;
