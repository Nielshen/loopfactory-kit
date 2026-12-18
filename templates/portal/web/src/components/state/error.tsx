/**
 * A failed load (plan 3.2): what failed in the user's words, what still
 * works, "Erneut versuchen", and the request id to copy. Never the
 * upstream's text: the error's code picks the sentence (`de.errors`).
 */
import { useState } from 'react';
import type { ApiError } from '@/api/errors';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { t } from '@/text';

/** The request id with a button that copies it. */
export function RequestId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(id).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  return (
    <p className="m-0 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>{t('states.requestId')}</span>
      <code className="rounded-[var(--radius-chip)] bg-muted px-1 font-mono text-[12px] text-foreground">{id}</code>
      <Button type="button" size="sm" variant="ghost" onClick={copy}>
        {copied ? t('states.copied') : t('states.copy')}
      </Button>
    </p>
  );
}

export function ErrorState({
  what,
  plural = false,
  error,
  works,
  onRetry,
  compact = false,
  className,
}: {
  /** What failed to load, as a subject: "Offen", "Die Kanäle". */
  what: string;
  /** `what` is plural: "Die Kanäle konnten …". */
  plural?: boolean;
  error: ApiError;
  /** What still works, one sentence. */
  works?: string | undefined;
  onRetry: () => void;
  /** Inside a region that has its own heading: no heading of its own. */
  compact?: boolean;
  className?: string;
}) {
  const title = t('states.failed', what, plural);
  return (
    <div data-state="error" className={cn('flex flex-col items-start gap-2', compact ? 'p-4' : 'surface px-6 py-6', className)}>
      {compact ? <p className="m-0 font-[650]">{title}</p> : <h2 className="m-0 text-[17px] font-[650]">{title}</h2>}
      <p className="m-0 text-sm text-bad">{t(`errors.${error.code}`)}</p>
      {works !== undefined && <p className="m-0 text-sm text-muted-foreground">{works}</p>}
      <Button type="button" size="sm" onClick={onRetry}>
        {t('states.retry')}
      </Button>
      {error.requestId !== null && <RequestId id={error.requestId} />}
    </div>
  );
}
