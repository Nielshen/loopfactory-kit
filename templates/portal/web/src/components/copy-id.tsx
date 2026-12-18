/**
 * An id to copy (plan 3.7, after Stripe): a commit, an image digest. It
 * shows a short form and copies the whole value, so a person or an agent
 * reading a screenshot can name exactly what runs. The confirmation is
 * said once, politely, and goes after two seconds; so is a failure.
 */
import { useEffect, useState } from 'react';
import { Icon } from '@/components/icons';
import { cn } from '@/lib/utils';
import { useRuntime } from '@/runtime';
import { t } from '@/text';

/** How long "kopiert" stays. */
export const COPIED_MS = 2_000;

/** The first 7 characters of a commit. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** `sha256:` and the first 12 hex digits of a digest. */
export function shortDigest(digest: string): string {
  const [algorithm, hex] = digest.includes(':') ? digest.split(':', 2) : ['sha256', digest];
  return `${algorithm}:${(hex ?? '').slice(0, 12)}`;
}

export function CopyId({
  label,
  value,
  short = value,
  className,
}: {
  /** What the id is, as a noun: "Commit", "Digest". */
  label: string;
  value: string;
  /** What is shown; the whole value by default. */
  short?: string;
  className?: string;
}) {
  const { clock } = useRuntime();
  const [said, setSaid] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => (said === 'idle' ? undefined : clock.after(COPIED_MS, () => setSaid('idle'))), [said, clock]);
  const copy = () => {
    // No clipboard (an insecure context) or a refusal: say so, the title still holds the id.
    if (navigator.clipboard === undefined) {
      setSaid('failed');
      return;
    }
    void navigator.clipboard.writeText(value).then(
      () => setSaid('copied'),
      () => setSaid('failed'),
    );
  };
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-0.5', className)}>
      <code title={value} className="truncate font-mono text-[12px] font-semibold">
        {short}
      </code>
      <button
        type="button"
        onClick={copy}
        aria-label={t('copy.button', label, short)}
        title={t('copy.button', label, value)}
        className="inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <Icon name={said === 'copied' ? 'check' : 'copy'} size={13} />
      </button>
      {/* Not a `status`: a screen has many ids, and its own status line stays the one. */}
      <span aria-live="polite" className="sr-only">
        {said === 'copied' ? t('copy.done', label) : said === 'failed' ? t('copy.failed') : ''}
      </span>
    </span>
  );
}
