import { useEffect, useRef, useState, useSyncExternalStore, type DragEvent } from 'react';
import type { FilePage, FilesApi, FilesLimits, FileView } from '@loopfactory/files/client';
import { Icon } from '@/components/icons';
import { Segmented } from '@/components/segmented';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { acceptedLine, formatBytes, typeLabel } from '@/lib/bytes';
import { browser } from '@/lib/download';
import { ago } from '@/lib/time';
import { failure, type Uploader, type UploadRow } from '@/lib/uploads';
import { cn } from '@/lib/utils';
import type { NavEntry } from '@/navigation';
import { useSession } from '@/resources';
import { Page } from '../admin/page';
import { useFilesSource, type FilesSource } from './source';

type View = 'mine' | 'all';

const NO_ROWS: readonly UploadRow[] = [];
const noSubscription = () => () => {};

/** The files source; the Dateien screen is mounted only under a provider. */
function useSource(): FilesSource {
  const source = useFilesSource();
  if (source === null) throw new Error('Dateien needs a <FilesProvider>');
  return source;
}

/** What `read` answers for `key`; `undefined` until it arrives, and while a new key loads. */
function useFilesRead<T>(key: string | null, read: (api: FilesApi) => Promise<T>): T | undefined {
  const { files } = useSource();
  const [state, setState] = useState<{ key: string; value: T }>();
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    if (key === null) return;
    let live = true;
    void latest.current(files).then(
      (value) => {
        if (live) setState({ key, value });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [files, key]);
  return state?.key === key ? state.value : undefined;
}

/** The uploader for the page's lifetime; `undefined` until the limits are known. */
function useUploader(limits: FilesLimits | undefined, onUploaded: () => void): Uploader | undefined {
  const { files, uploader: factory } = useSource();
  const [uploader, setUploader] = useState<Uploader>();
  const uploaded = useRef(onUploaded);
  uploaded.current = onUploaded;
  useEffect(() => {
    if (limits === undefined) return;
    const created = factory({ api: files, limits, onUploaded: () => uploaded.current() });
    setUploader(created);
    return () => created.destroy();
  }, [files, factory, limits]);
  return uploader;
}

/** Drop zone plus a file picker; keyboard users take the button. */
function DropZone({ limits, onFiles }: { limits: FilesLimits; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    onFiles([...event.dataTransfer.files]);
  };
  return (
    <section
      aria-label="Hochladen"
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      className={cn(
        'flex flex-col items-center gap-2 rounded-[var(--radius-card)] border-2 border-dashed px-6 py-7 text-center transition-colors',
        over ? 'border-primary bg-accent text-accent-foreground' : 'border-border bg-card',
      )}
    >
      <span aria-hidden="true" className="flex size-10 items-center justify-center rounded-full bg-accent text-accent-foreground">
        <Icon name="file" size={20} />
      </span>
      <p className="m-0 font-[650]">Dateien hierher ziehen</p>
      <Button variant="default" onClick={() => input.current?.click()}>
        Dateien auswählen
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Dateien auswählen"
        accept={limits.allowedTypes.join(',')}
        onChange={(e) => {
          onFiles([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
      <p className="m-0 text-xs text-muted-foreground">
        Bis {formatBytes(limits.maxFileBytes)} je Datei · {acceptedLine(limits.allowedTypes)}
      </p>
    </section>
  );
}

const STATE: Record<UploadRow['state'], { label: (row: UploadRow) => string; tone: 'info' | 'ok' | 'bad' }> = {
  starting: { label: () => 'Wartet', tone: 'info' },
  uploading: { label: (r) => `Lädt hoch · ${Math.round(r.progress * 100)} %`, tone: 'info' },
  verifying: { label: () => 'Wird geprüft', tone: 'info' },
  done: { label: () => 'Fertig', tone: 'ok' },
  failed: { label: () => 'Fehlgeschlagen', tone: 'bad' },
};

/** The running and finished uploads: progress, errors, cancel and retry. */
function Uploads({ uploader, rows }: { uploader: Uploader; rows: readonly UploadRow[] }) {
  const done = rows.filter((r) => r.state === 'done').length;
  const failed = rows.filter((r) => r.state === 'failed').length;
  return (
    <section aria-labelledby="uploads-title" className="surface flex flex-col px-[18px] py-4">
      <h2 id="uploads-title" className="m-0 pb-1 text-base font-bold">
        Uploads
      </h2>
      <p className="sr-only" aria-live="polite">
        {`${done} von ${rows.length} hochgeladen${failed > 0 ? `, ${failed} fehlgeschlagen` : ''}`}
      </p>
      <ul className="m-0 flex list-none flex-col p-0">
        {rows.map((row) => {
          const state = STATE[row.state];
          const running = row.state === 'starting' || row.state === 'uploading' || row.state === 'verifying';
          return (
            <li key={row.id} className="flex flex-col gap-1.5 border-b border-muted py-2.5 last:border-b-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-semibold" title={row.name}>
                  {row.name}
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">{formatBytes(row.size)}</span>
                <Badge tone={state.tone}>{state.label(row)}</Badge>
                {running && row.state !== 'verifying' && (
                  <Button size="sm" variant="ghost" aria-label={`${row.name}: abbrechen`} onClick={() => uploader.cancel(row.id)}>
                    Abbrechen
                  </Button>
                )}
                {row.state === 'failed' && row.retryable === true && (
                  <Button size="sm" aria-label={`${row.name}: erneut versuchen`} onClick={() => uploader.retry(row.id)}>
                    Erneut versuchen
                  </Button>
                )}
                {(row.state === 'done' || row.state === 'failed') && (
                  <Button size="sm" variant="ghost" aria-label={`${row.name}: ausblenden`} onClick={() => uploader.dismiss(row.id)}>
                    Ausblenden
                  </Button>
                )}
              </div>
              {running && (
                <div
                  role="progressbar"
                  aria-label={`${row.name} hochladen`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(row.progress * 100)}
                  className="h-1.5 overflow-hidden rounded-full bg-muted"
                >
                  <span className="block h-full rounded-full bg-primary transition-[width]" style={{ width: `${row.progress * 100}%` }} />
                </div>
              )}
              {row.error && <p className="m-0 text-sm text-bad">{row.error}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** One file in the list: download for everyone who sees it, delete with a confirm for writers. */
function FileRowView({ file, showOwner, canDelete, onDeleted }: { file: FileView; showOwner: boolean; canDelete: boolean; onDeleted: () => void }) {
  const { files } = useSource();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string>();
  const cell = 'border-b border-muted px-3 py-2.5';
  const download = async () => {
    setError(undefined);
    try {
      browser.save((await files.download(file.id)).url);
    } catch (e) {
      setError(failure(e, 'Herunterladen'));
    }
  };
  const remove = async () => {
    try {
      await files.remove(file.id);
      onDeleted();
    } catch (e) {
      setConfirm(false);
      setError(failure(e, 'Löschen'));
    }
  };
  return (
    <tr>
      <th scope="row" className={cn(cell, 'max-w-[28ch] text-left font-semibold')}>
        <span className="block truncate" title={file.name}>
          {file.name}
        </span>
        {error && <span className="block text-xs font-normal text-bad">{error}</span>}
      </th>
      <td className={cn(cell, 'whitespace-nowrap tabular-nums text-muted-foreground')}>{formatBytes(file.size)}</td>
      <td className={cell}>
        <Badge tone="line">{typeLabel(file.type)}</Badge>
      </td>
      {showOwner && <td className={cn(cell, 'whitespace-nowrap text-muted-foreground')}>{file.owner}</td>}
      <td className={cn(cell, 'whitespace-nowrap text-muted-foreground')}>{ago(file.readyAt ?? file.createdAt)}</td>
      <td className={cn(cell, 'whitespace-nowrap text-right')}>
        {confirm ? (
          <span className="inline-flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">Wirklich löschen?</span>
            <Button size="sm" variant="default" aria-label={`${file.name} löschen`} onClick={() => void remove()}>
              Löschen
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
              Behalten
            </Button>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <Button size="sm" aria-label={`${file.name} herunterladen`} onClick={() => void download()}>
              Herunterladen
            </Button>
            {canDelete && (
              <Button size="sm" variant="ghost" aria-label={`${file.name} löschen`} onClick={() => setConfirm(true)}>
                Löschen
              </Button>
            )}
          </span>
        )}
      </td>
    </tr>
  );
}

/**
 * Dateien: the organisation's files in object storage. Uploads go straight
 * from the browser to the store (Uppy, presigned by the files endpoints); the
 * list, downloads and deletion go through the endpoints, which check every
 * request again.
 */
export function Files({ entry }: { entry: NavEntry }) {
  const session = useSession().data;
  const roles = session?.roles ?? [];
  // For showing only, as the module's sample rule has it; its endpoints decide.
  const canWrite = roles.some((r) => r === 'owner' || r === 'admin' || r === 'entwickler');
  const seesAll = roles.some((r) => r === 'owner' || r === 'admin');
  const [view, setView] = useState<View>('mine');
  const [tick, setTick] = useState(0);
  /** Pages loaded beyond the first, with the cursor of the one after them. */
  const [more, setMore] = useState<{ files: readonly FileView[]; next: string | null; key: string }>();
  const reload = () => setTick((t) => t + 1);
  const limits = useFilesRead('limits', (api) => api.limits());
  const me = session?.user.id;
  const owner = view === 'all' && seesAll ? undefined : me;
  const listKey = `files:${owner ?? '*'}:${me ?? ''}:${tick}`;
  const loaded = useFilesRead(me === undefined ? null : listKey, (api) => api.list(owner === undefined ? {} : { owner }));
  // Keep the last list on screen while it reloads, so uploads in progress stay put.
  // Another user's list is never kept: a switch drops it.
  const last = useRef<{ me: string | undefined; page: FilePage } | undefined>(undefined);
  if (loaded !== undefined) last.current = { me, page: loaded };
  else if (last.current?.me !== me) last.current = undefined;
  const firstPage = loaded ?? last.current?.page;
  const extra = more?.key === listKey ? more : undefined;
  const list = firstPage === undefined ? undefined : [...firstPage.files, ...(extra?.files ?? [])];
  const next = extra === undefined ? (firstPage?.next ?? null) : extra.next;
  const { files: api } = useSource();
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string>();
  const loadMore = async () => {
    // One page at a time: a second click while one loads would add it twice.
    if (next === null || loadingMore) return;
    setLoadingMore(true);
    setMoreError(undefined);
    try {
      const page = await api.list({ ...(owner === undefined ? {} : { owner }), cursor: next });
      setMore({ files: [...(extra?.files ?? []), ...page.files], next: page.next, key: listKey });
    } catch (e) {
      setMoreError(failure(e, 'Laden'));
    } finally {
      setLoadingMore(false);
    }
  };
  const uploader = useUploader(canWrite ? limits : undefined, reload);
  const rows = useSyncExternalStore(uploader?.subscribe ?? noSubscription, uploader?.rows ?? (() => NO_ROWS));

  if (limits === undefined || list === undefined) return <main className="p-8 text-muted-foreground">Lädt …</main>;
  const showOwner = owner === undefined;
  const count = `${list.length}${next === null ? '' : '+'}`;
  return (
    <Page
      title={entry.label}
      icon={entry.icon}
      lead={`${count} ${count === '1' ? 'Datei' : 'Dateien'}`}
      aside={
        seesAll && (
          <Segmented<View>
            label="Welche Dateien"
            options={[
              { id: 'mine', label: 'Meine' },
              { id: 'all', label: 'Alle der Organisation' },
            ]}
            value={view}
            onChange={setView}
          />
        )
      }
    >
      {canWrite && uploader && <DropZone limits={limits} onFiles={(files) => uploader.add(files)} />}
      {uploader && rows.length > 0 && <Uploads uploader={uploader} rows={rows} />}
      <section aria-labelledby="files-title" className="surface flex min-w-0 flex-col gap-2 px-[18px] py-4">
        <h2 id="files-title" className="m-0 text-base font-bold">
          {showOwner ? 'Alle Dateien' : 'Meine Dateien'}
        </h2>
        {list.length === 0 ? (
          <p className="m-0 py-4 text-muted-foreground">{canWrite ? 'Noch keine Dateien. Zieh die erste hierher.' : 'Noch keine Dateien.'}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  {['Name', 'Größe', 'Typ', ...(showOwner ? ['Von'] : []), 'Hochgeladen'].map((h) => (
                    <th key={h} scope="col" className="border-b border-muted px-3 py-2.5 font-bold">
                      {h}
                    </th>
                  ))}
                  <th scope="col" className="border-b border-muted px-3 py-2.5">
                    <span className="sr-only">Aktionen</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.map((file) => (
                  <FileRowView key={file.id} file={file} showOwner={showOwner} canDelete={canWrite} onDeleted={reload} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {next !== null && (
          <Button size="sm" className="self-start" disabled={loadingMore} aria-busy={loadingMore} onClick={() => void loadMore()}>
            {loadingMore ? 'Lädt …' : 'Mehr laden'}
          </Button>
        )}
        {moreError && <p className="m-0 text-sm text-bad">{moreError}</p>}
        {!canWrite && <p className="m-0 pt-1 text-[13px] text-muted-foreground">Hochladen und Löschen können Owner, Admins und Entwickler.</p>}
      </section>
    </Page>
  );
}
