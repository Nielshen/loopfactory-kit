/**
 * Platform notice (plan 3.2): a maintenance or incident line, the same on
 * every screen. Its source is `delivery.notices`, which the API does not
 * carry yet; until it does, the shell has none to show.
 */
import { Icon } from '@/components/icons';
import { de } from '@/text/de';

export interface PlatformNotice {
  readonly id: string;
  readonly kind: 'maintenance' | 'incident';
  /** The platform's own sentence, plain text. */
  readonly text: string;
  /** The platform's status page, when there is one. */
  readonly href?: string;
}

export function NoticeLine({ notices }: { notices: readonly PlatformNotice[] }) {
  if (notices.length === 0) return null;
  return (
    <ul data-state="notice" aria-label={de.states.notices} className="m-0 flex list-none flex-col p-0">
      {notices.map((notice) => (
        <li key={notice.id} className={notice.kind === 'incident' ? 'bg-bad-soft text-bad' : 'bg-warn-soft text-warn'}>
          <p className="m-0 flex min-h-9 flex-wrap items-center justify-center gap-2 px-4 text-sm">
            <Icon name="alert" size={14} />
            <strong className="font-[650]">{de.states.notice[notice.kind]}</strong>
            <span>{notice.text}</span>
            {notice.href !== undefined && (
              <a href={notice.href} className="jump text-sm" target="_blank" rel="noreferrer">
                {de.states.status}
              </a>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}
