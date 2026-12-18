/**
 * An environment as an object (plan 3.7, after Vercel): what runs, since
 * when, from which change, and how far it is from dev. The tiles of a
 * project stand in a fixed order, Sandboxen → dev → prod (`byStage`).
 * Health is never colour alone: an icon of its own shape and a word.
 */
import type { Environment, EnvironmentKind, Health } from '@/api/gen';
import { CopyId, shortDigest, shortSha } from '@/components/copy-id';
import { Icon, type IconName } from '@/components/icons';
import { HEALTH_WORD } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { ago, endsIn, minutesUntil } from '@/lib/time';
import { cn } from '@/lib/utils';
import { de } from '@/text/de';

const HEALTH_ICON: Record<Health, IconName> = {
  ok: 'circle-check',
  warn: 'alert',
  bad: 'circle-x',
  off: 'circle-minus',
  unknown: 'circle-help',
};

const HEALTH_TONE: Record<Health, string> = {
  ok: 'text-ok',
  warn: 'text-warn',
  bad: 'text-bad',
  off: 'text-muted-foreground',
  unknown: 'text-muted-foreground',
};

/** A health as an icon of its own shape and a word; `word` replaces the health's own. */
export function HealthMark({ health, word = HEALTH_WORD[health], className }: { health: Health; word?: string; className?: string }) {
  return (
    <span data-health={health} className={cn('inline-flex items-center gap-1 text-xs font-[650]', HEALTH_TONE[health], className)}>
      <Icon name={HEALTH_ICON[health]} size={14} strokeWidth={2.2} />
      {word}
    </span>
  );
}

/** The short form of what runs: the commit's first 7 characters, else the image digest's. */
export function shortVersion(env: Environment): string {
  if (env.version === undefined) return '–';
  return env.version.commit === undefined ? shortDigest(env.version.digest) : shortSha(env.version.commit);
}

const STAGE_NAME: Record<EnvironmentKind, string> = { sandbox: 'Sandbox', dev: 'dev', prod: 'prod' };

/** A sandbox by its name, dev and prod by their stage. */
export function stageName(env: Pick<Environment, 'kind' | 'name'>): string {
  return env.kind === 'sandbox' ? env.name : STAGE_NAME[env.kind];
}

/** The anchor of an environment's tile: `/projekte/<id>#env-<name>`. */
export function envAnchor(name: string): string {
  return `env-${name}`;
}

/** The host of a link for its title; the URL itself when it is not absolute. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** The tile's health: not ready says so, with its reason code. */
function healthWord(env: Environment): string {
  if (env.status.ready) return HEALTH_WORD[env.health];
  return env.status.reason === undefined ? de.projects.notReady : `${de.projects.notReady}: ${env.status.reason}`;
}

/** One environment: health, age, change, commit and digest to copy, ref, expiry, distance to dev. */
export function EnvTile({ env, now = Date.now() }: { env: Environment; now?: number }) {
  const name = stageName(env);
  const version = env.version;
  // Absent is unknown, not 0: no line then.
  const behind = env.behindDev;
  const soon = env.expiresAt !== undefined && minutesUntil(env.expiresAt, now) < 60;
  return (
    <Card id={envAnchor(env.name)} aria-label={`${name}: ${version?.title ?? env.name}`} className="flex min-w-0 flex-1 flex-col gap-2 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <strong className="text-sm">{name}</strong>
        <HealthMark health={env.status.ready ? env.health : env.health === 'ok' ? 'warn' : env.health} word={healthWord(env)} />
        <span className="flex-1" />
        {env.deployedAt !== undefined && (
          <time dateTime={env.deployedAt} title={new Date(env.deployedAt).toLocaleString('de-DE')} className="text-xs text-muted-foreground">
            {ago(env.deployedAt, now)}
          </time>
        )}
      </div>
      <div className="text-[15px] font-[650] leading-tight">{version?.title ?? '–'}</div>
      {version !== undefined && (
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 text-xs">
          {version.commit !== undefined && (
            <>
              <dt className="text-muted-foreground">Commit</dt>
              <dd className="m-0 min-w-0">
                <CopyId label="Commit" value={version.commit} short={shortSha(version.commit)} />
              </dd>
            </>
          )}
          <dt className="text-muted-foreground">Digest</dt>
          <dd className="m-0 min-w-0">
            <CopyId label="Digest" value={version.digest} short={shortDigest(version.digest)} />
          </dd>
        </dl>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {version?.ref !== undefined && (
          <Badge tone={env.kind === 'sandbox' ? 'info' : 'line'} className="font-mono text-[11px]" title={env.kind === 'prod' ? 'Release' : 'Branch'}>
            {version.ref}
          </Badge>
        )}
        {env.url !== undefined && (
          <a href={env.url} className="inline-flex min-h-6 items-center text-xs font-semibold no-underline hover:underline">
            {hostOf(env.url)} ↗
          </a>
        )}
      </div>
      {env.expiresAt !== undefined && (
        <span className={cn('mt-auto text-xs', soon ? 'font-[650] text-warn' : 'text-muted-foreground')}>{endsIn(env.expiresAt, now)}</span>
      )}
      {behind !== undefined && (
        <div
          className={cn(
            'border-t border-muted pt-2 text-xs',
            env.kind === 'sandbox' && 'text-muted-foreground',
            env.kind !== 'sandbox' && behind === 0 && 'font-[650] text-ok',
            env.kind !== 'sandbox' && behind > 0 && 'font-[650] text-warn',
          )}
        >
          {env.kind !== 'sandbox' && behind === 0 ? de.projects.upToDate : de.projects.behind(behind)}
        </div>
      )}
    </Card>
  );
}
