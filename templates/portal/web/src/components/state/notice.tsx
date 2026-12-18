/**
 * Platform notice (plan 3.2): a maintenance or incident line, the same on
 * every screen. Its source is `delivery.notices`, which the API does not
 * carry yet; until it does, the shell has none to show.
 */
import { Icon } from '@/components/icons';
import { t } from '@/text';

export interface PlatformNotice {
  readonly id: string;
  readonly kind: 'maintenance' | 'incident';
  /** The platform's own sentence, plain text. */
  readonly text: string;
  /** The platform's status page, when there is one; only an `https:` URL is linked. */
  readonly href?: string;
}

/** The status link, when it is an `https:` URL: a notice's text is the platform's, its link must not run code. */
function statusLink(href: string | undefined): string | undefined {
  if (href === undefined) return undefined;
  try {
    return new URL(href).protocol === 'https:' ? href : undefined;
  } catch {
    return undefined;
  }
}

export function NoticeLine({ notices }: { notices: readonly PlatformNotice[] }) {
  if (notices.length === 0) return null;
  return (
    <ul data-state="notice" aria-label={t('states.notices')} className="m-0 flex list-none flex-col p-0">
      {notices.map((notice) => {
        const link = statusLink(notice.href);
        return (
          <li key={notice.id} className={notice.kind === 'incident' ? 'bg-bad-soft text-bad' : 'bg-warn-soft text-warn'}>
            <p className="m-0 flex min-h-9 flex-wrap items-center justify-center gap-2 px-4 text-sm">
              <Icon name="alert" size={14} />
              <strong className="font-[650]">{t(`states.notice.${notice.kind}`)}</strong>
              <span>{notice.text}</span>
              {link !== undefined && (
                <a href={link} className="jump text-sm" target="_blank" rel="noreferrer">
                  {t('states.status')}
                </a>
              )}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
