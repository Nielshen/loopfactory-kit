/**
 * "Secrets": which secrets an app asks for, which of them are set and since
 * when (`secret-list.tsx`), and a form that sets one value. Who may only see
 * the list gets no form.
 *
 * Where the list is missing (a platform older than `secrets.list`, or one
 * that fails), the page says so, and somebody types the name.
 *
 * The value:
 * - It lives in its field and nowhere else: the field is uncontrolled, so
 *   no state, no attribute and no draft holds it. It is read when it is
 *   sent, and the field is replaced by an empty one before the request
 *   leaves, whatever the answer will be.
 * - There is no `<form>` and the field has no `name`: Enter sends nothing,
 *   and nothing can put the value into an address.
 * - What became of it is kept above the page, without the value
 *   (`lib/secret-log.ts`): it is still there when somebody comes back, and
 *   beside the dialog of a session that expired, which ends the form.
 * - The field of one line is a password field although a browser may offer
 *   to save what is in it: only for that type does it leave the text out of
 *   what it keeps itself (a restored tab, the clipboard, suggestions).
 *
 * What it replaces: a request names the version it replaces. That is 0,
 * or the one the list showed when somebody turned to this secret, or the one
 * this tab was told when it set the value itself, or the one an attempt with
 * an open outcome named. A version that comes up later, while somebody
 * types, is not taken over. Where another one is set, nothing is
 * overwritten: the page says so and offers a second button, for the version
 * the list has now; without a list, somebody names it.
 *
 * An unknown outcome is said as one, and nothing is sent again by itself.
 */
import { useEffect, useId, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react';
import type { Project, SecretEntry, Session } from '@/api/gen';
import { Icon } from '@/components/icons';
import { Segmented } from '@/components/segmented';
import { Degraded } from '@/components/state/degraded';
import { Empty } from '@/components/state/empty';
import { ErrorState, RequestId } from '@/components/state/error';
import { Forbidden } from '@/components/state/forbidden';
import { useOffline } from '@/components/state/offline';
import { Bone, Loading } from '@/components/state/skeleton';
import { Button } from '@/components/ui/button';
import { holds, ownerOf, type SecretOutcome, type SecretRecord } from '@/lib/secret-log';
import { answered, nameProblem, nextVersion, placeKey, readAnswer, started, unsetFirst, valueProblem, versionOf, type SecretAnswer, type SecretPlace } from '@/lib/secrets';
import { byStage } from '@/lib/stages';
import { date } from '@/lib/time';
import { cn } from '@/lib/utils';
import type { NavEntry } from '@/navigation';
import { allows, useProjects, useRetry, useSecretRecord, useSecrets, useSetSecret } from '@/resources';
import { useRuntime } from '@/runtime';
import { t } from '@/text/lazy';
import { Page } from './page';
import { SetList } from './secret-list';

/** The ops as the session's permissions name them. An older platform names no `secrets.list`. */
const SET = 'secrets.set';
const LIST = 'secrets.list';

const FIELD = 'box-border min-h-[42px] w-full rounded-[10px] border-0 bg-muted px-3 text-base text-foreground';

/** Asks the browser and the common password managers neither to fill a field in nor to keep it. */
const UNKEPT = {
  spellCheck: false,
  autoCapitalize: 'none',
  autoCorrect: 'off',
  'data-1p-ignore': '',
  'data-bwignore': '',
  'data-lpignore': 'true',
} as const;

type FieldName = 'project' | 'env' | 'name' | 'value' | 'version';
type Problems = Partial<Record<FieldName, string>>;
type Lines = 'one' | 'many';

/** The attributes that tie a control to its problem and its hint. */
function described(id: string, problem: string | undefined, hint?: string) {
  const by = [...(problem === undefined ? [] : [`${id}-problem`]), ...(hint === undefined ? [] : [`${id}-hint`])].join(' ');
  return { id, 'aria-invalid': problem === undefined ? undefined : true, 'aria-describedby': by === '' ? undefined : by } as const;
}

/** `alert`: the problem comes up while somebody is in the field, so it is read out at once. */
function Field({ id, label, hint, problem, alert = false, aside, children }: { id: string; label: string; hint?: string; problem: string | undefined; alert?: boolean; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-[34px] flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-[650]">
          {label}
        </label>
        {aside}
      </div>
      {children}
      {problem !== undefined && (
        <p id={`${id}-problem`} role={alert ? 'alert' : undefined} className="m-0 text-[13px] text-bad">
          {problem}
        </p>
      )}
      {hint !== undefined && (
        <p id={`${id}-hint`} className="m-0 text-[13px] text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

function Choice({ id, label, hint, problem, options, value, onChange }: { id: string; label: string; hint?: string; problem: string | undefined; options: readonly { id: string; label: string }[]; value: string; onChange: (id: string) => void }) {
  return (
    <Field id={id} label={label} {...(hint === undefined ? {} : { hint })} problem={problem}>
      <select {...described(id, problem, hint)} className={FIELD} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="" disabled>
          {t('secrets.choose')}
        </option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

const nameOf = (place: SecretPlace): string => t('secrets.place', place.name, place.env, place.project);

/** The sentence for an answer: what it says about the value, first. */
function sentence({ place, named, typed, answer }: SecretOutcome): string {
  const where = nameOf(place);
  switch (answer.kind) {
    case 'set':
      return t('secrets.done', where, answer.version);
    case 'taken':
      if (named === 0) return t('secrets.taken.exists', where);
      return typed ? t('secrets.taken.other', where, named) : t('secrets.taken.since', where);
    case 'absent':
    case 'refused':
      // Of this attempt only: an earlier one may have set a value.
      return t('secrets.refused', where);
    case 'unknown':
      return t('secrets.unknown', where);
  }
}

/** What to do now, below the sentence. `entry`: what the list says of this secret since the answer, if it does; `null` while it is asked. */
function Next({ outcome: { answer, named, unclear }, entry }: { outcome: SecretOutcome; entry: SecretEntry | null | undefined }) {
  const open = unclear && <p className="m-0">{t('secrets.stillOpen')}</p>;
  switch (answer.kind) {
    case 'set':
      return (
        <ul className="m-0 list-disc pl-5">
          <li>{t('secrets.next.minutes')}</li>
          <li>{t('secrets.next.restart')}</li>
          <li>{t('secrets.next.withdraw')}</li>
          {entry === undefined && <li>{t('secrets.next.version')}</li>}
        </ul>
      );
    case 'taken':
      return (
        <>
          {unclear && <p className="m-0">{t('secrets.taken.own', named + 1)}</p>}
          {entry !== null && (
            <p className="m-0">
              {entry === undefined
                ? t('secrets.taken.how')
                : entry.setAt === undefined
                  ? t('secrets.taken.gone', entry.version)
                  : t('secrets.taken.now', entry.version, date(entry.setAt))}
            </p>
          )}
        </>
      );
    case 'absent':
      return (
        <>
          <p className="m-0">{t('secrets.absent')}</p>
          {open}
        </>
      );
    case 'refused': {
      const { code, retryAfterMs } = answer.error;
      const wait = code === 'rate-limited' && retryAfterMs !== null;
      const why = answer.why === null ? t(`errors.${code}`) : t(`secrets.why.${answer.why}`);
      return (
        <>
          <p className="m-0">{wait ? t('secrets.limited', Math.max(1, Math.ceil(retryAfterMs / 60_000))) : why}</p>
          {open}
        </>
      );
    }
    case 'unknown':
      return <p className="m-0">{t('secrets.unknownNext')}</p>;
  }
}

const GROUND: Record<SecretAnswer['kind'], string> = {
  set: 'bg-ok-soft',
  taken: 'bg-warn-soft',
  absent: 'bg-warn-soft',
  refused: 'bg-bad-soft',
  unknown: 'bg-warn-soft',
};

/** The places this tab set or tried, but for the one whose version or open outcome is said above. */
function Ledger({ record: { sending, outcome, versions, unclear } }: { record: SecretRecord }) {
  const shown = sending ?? (outcome?.answer.kind === 'set' || outcome?.answer.kind === 'unknown' ? outcome : null);
  const others = [
    ...[...unclear].map(([key, { place }]) => ({ key, text: t('secrets.ledger.open', nameOf(place)) })),
    ...[...versions].filter(([key]) => !unclear.has(key)).map(([key, { place, version }]) => ({ key, text: t('secrets.ledger.version', nameOf(place), version) })),
  ].filter(({ key }) => shown === null || key !== placeKey(shown.place));
  if (others.length === 0) return null;
  return (
    <div data-ledger="" className="text-[13px] text-muted-foreground">
      <p className="m-0">{t('secrets.ledger.title')}</p>
      <ul className="m-0 list-disc break-words pl-5">
        {others.map(({ key, text }) => (
          <li key={key}>{text}</li>
        ))}
      </ul>
    </div>
  );
}

/** What this tab knows of the values sent from it; never a value. */
function Outcomes({ record, entry }: { record: SecretRecord; entry?: SecretEntry | null | undefined }) {
  const { sending, outcome } = record;
  const error = outcome !== null && 'error' in outcome.answer ? outcome.answer.error : null;
  return (
    <>
      {/* Always there, so that the outcome is announced when it comes. */}
      <div role="status">
        {sending !== null && <p className="m-0 break-words text-sm">{t('secrets.underway', nameOf(sending.place))}</p>}
        {outcome !== null && (
          <div data-outcome={outcome.answer.kind} className={cn('flex flex-col gap-1.5 rounded-[10px] px-4 py-3 text-sm', GROUND[outcome.answer.kind])}>
            <p className="m-0 flex items-start gap-2 font-[650]">
              <Icon name={outcome.answer.kind === 'set' ? 'check' : 'alert'} size={16} />
              <span className="min-w-0 break-words">{sentence(outcome)}</span>
            </p>
            <Next outcome={outcome} entry={entry} />
          </div>
        )}
      </div>
      {error !== null && error.requestId !== null && <RequestId id={error.requestId} />}
      <Ledger record={record} />
    </>
  );
}

/**
 * Beside the dialog of an expired session: that a typed value is gone, and
 * what is known of the ones sent, which the sign-in takes from this page.
 */
export function SecretsExpired({ record }: { record: SecretRecord }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <p className="m-0 text-muted-foreground">{t('secrets.expired.value')}</p>
      {holds(record) && <p className="m-0 text-muted-foreground">{t('secrets.expired.note')}</p>}
      <Outcomes record={record} />
    </div>
  );
}

/** What the page showed when somebody turned to a secret: the version a send replaces. */
interface Seen {
  readonly key: string;
  readonly outcome: SecretOutcome | null;
  readonly version: number;
}

function SecretForm({ apps, session }: { apps: readonly Project[]; session: Session }) {
  const base = useId();
  const ids: Record<FieldName, string> = { project: `${base}-project`, env: `${base}-env`, name: `${base}-name`, value: `${base}-value`, version: `${base}-version` };
  const offline = useOffline();
  const setSecret = useSetSecret();
  const retry = useRetry();
  const maySet = allows(session, SET);
  const mayList = allows(session, LIST);
  const { secretLog } = useRuntime();
  const owner = ownerOf(session);
  const record = useSecretRecord(session);
  const { outcome } = record;
  const sending = record.sending !== null;
  // Back on the page: the form is where the last value went.
  const [back] = useState(() => {
    const last = (record.sending ?? record.outcome)?.place;
    return last !== undefined && apps.some((p) => p.id === last.project) ? last : { project: '', env: '', name: '' };
  });
  const [picked, setPicked] = useState({ project: back.project, env: back.env });
  const [named, setNamed] = useState(back.name);
  const [lines, setLines] = useState<Lines>('one');
  const [typed, setTyped] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  /** One more after each value sent: the field is a new one, without the old one's undo. */
  const [round, setRound] = useState(0);
  const field = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  const only = <T,>(list: readonly T[]): T | undefined => (list.length === 1 ? list[0] : undefined);
  const app = apps.find((p) => p.id === picked.project) ?? only(apps);
  const environments = byStage(app?.environments ?? []);
  const env = environments.find((e) => e.name === picked.env) ?? only(environments);
  const query = app === undefined || env === undefined ? null : { project: app.id, env: env.name };
  const listed = useSecrets(mayList ? query : null);
  const entries = listed.data === undefined ? undefined : unsetFirst(listed.data.items);
  const entry = entries === undefined ? undefined : (entries.find((e) => e.name === named) ?? only(entries));
  const name = entries === undefined ? named : (entry?.name ?? '');
  const place: SecretPlace = { project: app?.id ?? '', env: env?.name ?? '', name };
  const key = placeKey(place);
  /** Another version is set at this very place: only the second button sends. */
  const taken = outcome?.answer.kind === 'taken' && placeKey(outcome.place) === key;
  // The version stays the one that was shown, until somebody turns to another secret or an answer comes.
  const [pinned, setPinned] = useState<Seen | null>(null);
  const current = pinned !== null && pinned.key === key && pinned.outcome === outcome ? pinned : null;
  // Refused for this very version: the list is older than the answer.
  const outdated = taken && entry?.version === outcome.named;
  if (current === null && entry !== undefined && !outdated) setPinned({ key, outcome, version: entry.version });
  const seen = entry === undefined ? undefined : current?.version;
  const next = nextVersion(record, key, seen);
  /** Nothing there to replace, as far as the page knows. */
  const vacant = next === 0 || (entry !== undefined && entry.setAt === undefined && entry.version === next);
  /** Only a person knows the version to replace. */
  const asks = taken && seen === undefined;
  // One button takes the other's place, and the focus is gone with it: on to the value, which is typed next.
  const asked = useRef(asks);
  useEffect(() => {
    if (asked.current === asks) return;
    asked.current = asks;
    if (document.activeElement === null || document.activeElement === document.body) field.current?.focus();
  }, [asks]);
  /** What the list says of the secret the outcome is about, once it is newer than the answer. */
  const since = outcome === null || placeKey(outcome.place) !== key ? undefined : !outdated ? entry : listed.error === null ? null : undefined;

  const solved = (which: FieldName) => setProblems(({ [which]: _solved, ...rest }) => rest);
  /** Another place: what was said of the last one no longer belongs to the form. What came for an earlier place stays until the next send. */
  const moved = (which: FieldName) => {
    solved(which);
    if (outcome !== null && placeKey(outcome.place) === key) secretLog.writer(owner)((all) => ({ ...all, outcome: null }));
    setTyped('');
  };

  const problemsOf = (value: string, version: number | null): Problems => {
    const badName = nameProblem(name);
    const badValue = valueProblem(value);
    return {
      ...(place.project === '' ? { project: t('secrets.problems.project') } : {}),
      ...(place.env === '' ? { env: t('secrets.problems.env') } : {}),
      ...(badName === null ? {} : { name: t(`secrets.problems.name.${badName}`) }),
      ...(badValue === null ? {} : { value: t(`secrets.problems.value.${badValue}`) }),
      ...(version === null ? { version: t('secrets.problems.version') } : {}),
    };
  };

  const send = async (version: number | null) => {
    if (secretLog.read(owner).sending !== null) return;
    const value = field.current?.value ?? '';
    const found = problemsOf(value, version);
    setProblems(found);
    const first = (['project', 'env', 'name', 'value', 'version'] as const).find((which) => found[which] !== undefined);
    if (first !== undefined || version === null) {
      if (first !== undefined) document.getElementById(ids[first])?.focus();
      return;
    }
    const write = secretLog.writer(owner);
    if (field.current !== null) field.current.value = '';
    setRound((n) => n + 1);
    setTyped('');
    // The only secret is chosen by itself; it stays the one meant if the list goes away.
    setNamed(place.name);
    write((all) => started(all, place, version));
    const answer = readAnswer(await setSecret({ ...place, version, value }));
    // To the log, not to the form: it may be gone by now.
    write((all) => answered(all, answer));
    if (mayList) retry('secrets.list', { query: { project: place.project, env: place.env } });
  };

  /** A field of one line drops the line ends of what comes in, and a key file without them is no key. */
  const oneLine = (event: ClipboardEvent | DragEvent, text: string) => {
    if (!/[\r\n]/.test(text.trim())) return;
    event.preventDefault();
    setProblems((all) => ({ ...all, value: t('secrets.problems.value.lines') }));
  };

  const valueField = {
    ...UNKEPT,
    ...described(ids.value, problems.value, t('secrets.valueHint')),
    onChange: () => {
      if (problems.value !== undefined) solved('value');
    },
  };
  const hold = (element: HTMLInputElement | HTMLTextAreaElement | null) => {
    field.current = element;
  };

  const label = maySet ? t('secrets.form') : t('secrets.list.title');
  const list = <SetList asked={mayList} snapshot={query === null ? null : listed} entries={entries} byHand={maySet} onRetry={() => query !== null && retry('secrets.list', { query })} />;
  const loading = mayList && query !== null && entries === undefined && listed.state === 'loading';
  // Without a name there is nothing to set; the platform would refuse any other.
  const form = maySet && !loading && entries?.length !== 0;

  return (
    <section aria-label={label} className="surface flex max-w-[720px] flex-col gap-4 px-6 py-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <Choice
          id={ids.project}
          label={t('secrets.app')}
          problem={problems.project}
          options={apps.map((p) => ({ id: p.id, label: p.name }))}
          value={place.project}
          onChange={(project) => {
            setPicked({ project, env: '' });
            moved('project');
          }}
        />
        <Choice
          id={ids.env}
          label={t('secrets.env')}
          {...(app !== undefined && environments.length === 0 ? { hint: t('secrets.noEnv') } : {})}
          problem={problems.env}
          options={environments.map((e) => ({ id: e.name, label: e.name }))}
          value={place.env}
          onChange={(chosen) => {
            setPicked({ project: place.project, env: chosen });
            moved('env');
          }}
        />
      </div>
      {list}
      {!form ? (
        <Outcomes record={record} />
      ) : (
        <>
          {entries !== undefined ? (
            <Choice
              id={ids.name}
              label={t('secrets.name')}
              problem={problems.name}
              options={entries.map((e) => ({ id: e.name, label: e.name }))}
              value={name}
              onChange={(chosen) => {
                setNamed(chosen);
                moved('name');
              }}
            />
          ) : (
            <Field id={ids.name} label={t('secrets.name')} hint={t('secrets.nameHint')} problem={problems.name}>
              <input
                {...UNKEPT}
                {...described(ids.name, problems.name, t('secrets.nameHint'))}
                type="text"
                autoComplete="off"
                className={cn(FIELD, 'font-mono')}
                value={name}
                onChange={(e) => {
                  setNamed(e.target.value);
                  moved('name');
                }}
              />
            </Field>
          )}
          <Field
            id={ids.value}
            label={t('secrets.value')}
            hint={t('secrets.valueHint')}
            problem={problems.value}
            alert={problems.value === t('secrets.problems.value.lines')}
            aside={
              <Segmented
                label={t('secrets.lines')}
                options={[
                  { id: 'one', label: t('secrets.line.one') },
                  { id: 'many', label: t('secrets.line.many') },
                ]}
                value={lines}
                onChange={(next) => {
                  setLines(next);
                  solved('value');
                }}
              />
            }
          >
            {lines === 'one' ? (
              <input key={`one-${round}`} ref={hold} {...valueField} type="password" autoComplete="new-password" onPaste={(e) => oneLine(e, e.clipboardData.getData('text'))} onDrop={(e) => oneLine(e, e.dataTransfer.getData('text'))} className={FIELD} />
            ) : (
              <textarea key={`many-${round}`} ref={hold} {...valueField} autoComplete="off" rows={6} className={cn(FIELD, 'resize-y py-2.5 font-mono text-sm [-webkit-text-security:disc]')} />
            )}
          </Field>
          <Outcomes record={record} entry={since} />
          {asks ? (
            <div className="flex flex-col items-start gap-3">
              <Field id={ids.version} label={t('secrets.taken.version')} problem={problems.version}>
                <input
                  {...described(ids.version, problems.version)}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  className={FIELD}
                  value={typed}
                  onChange={(e) => {
                    setTyped(e.target.value);
                    solved('version');
                  }}
                />
              </Field>
              <Button type="button" disabled={offline} onClick={() => void send(versionOf(typed))}>
                {t('secrets.taken.button')}
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="default" disabled={offline} aria-disabled={sending ? true : undefined} onClick={() => void send(next)}>
                {sending ? t('secrets.sending') : taken ? t('secrets.taken.button') : vacant ? t('secrets.set') : t('secrets.replace')}
              </Button>
              {!vacant && !sending && !record.unclear.has(key) && (
                <span className="text-[13px] text-muted-foreground">
                  {record.versions.get(key)?.version === next ? t('secrets.replaces', next) : t('secrets.replacesSeen', next)}
                </span>
              )}
            </div>
          )}
          {offline && <p className="m-0 text-[13px] text-muted-foreground">{t('secrets.offline')}</p>}
        </>
      )}
    </section>
  );
}

const SKELETON = <Bone className="h-[320px] max-w-[720px]" />;

export function Secrets({ entry, session }: { entry: NavEntry; session: Session }) {
  const projects = useProjects();
  const retry = useRetry();
  const list = projects.data?.items;
  const apps = list?.filter((p) => p.kind === 'app') ?? [];
  // What was sent is said even where there is no form to say it in.
  const outcomes = <Outcomes record={useSecretRecord(session)} />;
  return (
    <Page title={entry.label} icon={entry.icon} lead={t(allows(session, SET) || !allows(session, LIST) ? 'secrets.lead' : 'secrets.leadRead')}>
      {!allows(session, SET) && !allows(session, LIST) ? (
        <>
          {outcomes}
          <Forbidden what={t('secrets.theSecrets')} />
        </>
      ) : list === undefined && projects.state === 'forbidden' ? (
        <>
          {outcomes}
          <Forbidden what={t('secrets.apps')} />
        </>
      ) : list === undefined && projects.state === 'error' && projects.error !== null ? (
        <>
          {outcomes}
          <ErrorState what={t('secrets.theApps')} plural error={projects.error} onRetry={() => retry('projects')} />
        </>
      ) : (
        <Loading loading={list === undefined} label={t('secrets.theApps')} skeleton={SKELETON}>
          <Degraded snapshot={projects} section="delivery" source={t('projects.sources.delivery')}>
            {apps.length === 0 ? (
              <>
                {outcomes}
                <Empty kind="unused" title={t('projects.emptyTitle')}>
                  {t('secrets.noApps')}
                </Empty>
              </>
            ) : (
              <SecretForm key={ownerOf(session)} apps={apps} session={session} />
            )}
          </Degraded>
        </Loading>
      )}
    </Page>
  );
}
