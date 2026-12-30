/**
 * Session expired (plan 3.2): a dialog "Sitzung abgelaufen · Neu anmelden"
 * over the console, never a silent redirect in the middle of typing. The
 * drafts and the messages not confirmed are in `sessionStorage`
 * (`lib/draft.ts`) and come back after the sign-in, which returns to the
 * place the user is at now. It cannot be dismissed: without a session
 * nothing loads. A sign-in in another tab ends it, since the next pulse
 * that succeeds reloads the session.
 *
 * `children` say what the drafts' sentence does not cover: what is only in
 * this page's memory, which the sign-in ends.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { loginHref } from '@/router';
import { t } from '@/text';

export function ExpiredDialog({ children }: { children?: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element !== null && !element.open) element.showModal();
    return () => {
      if (element?.open) element.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      data-state="expired"
      aria-labelledby="lf-expired-title"
      aria-describedby="lf-expired-text"
      onCancel={(event) => event.preventDefault()}
      className="m-auto w-[min(440px,calc(100vw-24px))] rounded-[var(--radius-card)] border-0 bg-popover p-0 text-popover-foreground shadow-[var(--shadow-popover)] outline outline-1 -outline-offset-1 outline-border backdrop:bg-foreground/25"
    >
      <div className="flex flex-col items-start gap-3 px-6 py-5">
        <h2 id="lf-expired-title" className="m-0 text-[17px] font-[650]">
          {t('session.expiredTitle')}
        </h2>
        <div id="lf-expired-text" className="flex min-w-0 max-w-full flex-col gap-3">
          <p className="m-0 text-sm text-muted-foreground">{t('session.expiredText')}</p>
          {children}
        </div>
        {/* The modal keeps the user where they are: the place now is the one to return to. */}
        <a
          href={loginHref()}
          autoFocus
          className="inline-flex min-h-10 items-center rounded-lg bg-primary px-3.5 text-sm font-[650] text-primary-foreground no-underline hover:bg-primary/90"
        >
          {t('session.signIn')}
        </a>
      </div>
    </dialog>
  );
}
