import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FilesApiError, type FilesApi } from '@loopfactory/files/client';
import { browser, safeDownloadUrl } from '@/lib/download';
import { createMockFilesApi, mockUploader } from '../../../test/files-api';
import { a11yViolations, asSession, renderConsole, scenario, withFeatures, type DemoUser } from '../../../test/render';

/** Dateien is a module: the session lists its feature, and the console has its source. */
const withFiles = (user: DemoUser = 'mara') => ({ overrides: withFeatures(['chat', 'offen', 'projects', 'monitoring', 'files'], user) });

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

function picker(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) throw new Error('no file input');
  return input;
}

const pdf = (name: string, size = 2000) => new File([new Uint8Array(size)], name, { type: 'application/pdf' });

describe('Dateien', () => {
  test('is a module in the top navigation and lists my files with size, type and age', async () => {
    renderConsole('#/dateien', withFiles());
    expect(await screen.findByRole('heading', { name: 'Dateien', level: 1 })).toBeTruthy();
    expect(screen.getByRole('link', { name: /^Dateien/ }).getAttribute('aria-current')).toBe('page');
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getByRole('rowheader').textContent)).toEqual(['Angebot Nordwerk 2027.pdf', 'Preisliste Q1.xlsx']);
    expect(within(rows[0] as HTMLElement).getByText('1,2 MB')).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByText('PDF')).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText('XLSX')).toBeTruthy();
    expect(screen.getByText('2 Dateien')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Hochladen' })).toBeTruthy();
    expect(await a11yViolations()).toEqual([]);
  });

  test('owners switch to all files of the organisation, with who uploaded them', async () => {
    const user = userEvent.setup();
    renderConsole('#/dateien', withFiles());
    await user.click(await screen.findByRole('button', { name: 'Alle der Organisation' }));
    expect(await screen.findByRole('heading', { name: 'Alle Dateien', level: 2 })).toBeTruthy();
    expect(await screen.findByRole('rowheader', { name: 'Messestand.mp4' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Von' })).toBeTruthy();
  });

  test('a developer uploads: progress, then the file is in the list', async () => {
    const user = userEvent.setup();
    renderConsole('#/dateien', withFiles('jonas'));
    await screen.findByRole('rowheader', { name: 'Messestand.mp4' });
    expect(screen.queryByRole('button', { name: 'Alle der Organisation' })).toBeNull();
    await user.upload(picker(), pdf('Lieferschein 4711.pdf'));
    const uploads = await screen.findByRole('region', { name: 'Uploads' });
    expect(within(uploads).getByText('Lieferschein 4711.pdf')).toBeTruthy();
    expect(await within(uploads).findByRole('progressbar', { name: 'Lieferschein 4711.pdf hochladen' })).toBeTruthy();
    expect(await within(uploads).findByText('Fertig', {}, { timeout: 3000 })).toBeTruthy();
    expect(await screen.findByRole('rowheader', { name: 'Lieferschein 4711.pdf' })).toBeTruthy();
    await user.click(within(uploads).getByRole('button', { name: 'Lieferschein 4711.pdf: ausblenden' }));
    expect(screen.queryByRole('region', { name: 'Uploads' })).toBeNull();
  });

  test('a type the limits refuse fails at once, in words, without retry', async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderConsole('#/dateien', withFiles('jonas'));
    await screen.findByRole('table');
    await user.upload(picker(), new File(['<b>x</b>'], 'seite.html', { type: 'text/html' }));
    const uploads = await screen.findByRole('region', { name: 'Uploads' });
    expect(within(uploads).getByText('Dieser Dateityp ist nicht erlaubt.')).toBeTruthy();
    expect(within(uploads).getByText('Fehlgeschlagen')).toBeTruthy();
    expect(within(uploads).queryByRole('button', { name: /erneut versuchen/ })).toBeNull();
  });

  test('cancel stops an upload; nothing lands in the list', async () => {
    const user = userEvent.setup();
    renderConsole('#/dateien', withFiles('jonas'));
    await screen.findByRole('table');
    await user.upload(picker(), pdf('Entwurf.pdf'));
    const uploads = await screen.findByRole('region', { name: 'Uploads' });
    await user.click(await within(uploads).findByRole('button', { name: 'Entwurf.pdf: abbrechen' }));
    expect(screen.queryByRole('region', { name: 'Uploads' })).toBeNull();
    await new Promise((r) => setTimeout(r, 700));
    expect(screen.queryByRole('rowheader', { name: 'Entwurf.pdf' })).toBeNull();
  });

  test('download asks for a short-lived URL and hands it to the browser', async () => {
    const user = userEvent.setup();
    const save = spyOn(browser, 'save').mockImplementation(() => {});
    spies.push(save);
    renderConsole('#/dateien', withFiles());
    await user.click(await screen.findByRole('button', { name: 'Angebot Nordwerk 2027.pdf herunterladen' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[0]).toStartWith('https://objects.example.test/download/');
  });

  test('delete asks first, then the file is gone', async () => {
    const user = userEvent.setup();
    renderConsole('#/dateien', withFiles());
    await user.click(await screen.findByRole('button', { name: 'Preisliste Q1.xlsx löschen' }));
    expect(screen.getByText('Wirklich löschen?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Behalten' }));
    expect(screen.getByRole('rowheader', { name: 'Preisliste Q1.xlsx' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Preisliste Q1.xlsx löschen' }));
    // The confirm replaces the first button; it moves the file to the bin (a soft delete).
    await user.click(screen.getByRole('button', { name: 'Preisliste Q1.xlsx löschen' }));
    await waitFor(() => expect(screen.queryByRole('rowheader', { name: 'Preisliste Q1.xlsx' })).toBeNull());
  });

  test('a reader sees and downloads own files but cannot upload or delete', async () => {
    renderConsole('#/dateien', withFiles('lea'));
    expect(await screen.findByRole('rowheader', { name: 'Notizen Kundentermin.txt' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Hochladen' })).toBeNull();
    expect(screen.queryByRole('button', { name: /löschen$/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Notizen Kundentermin.txt herunterladen' })).toBeTruthy();
    expect(screen.getByText('Hochladen und Löschen können Owner, Admins und Entwickler.')).toBeTruthy();
    expect(await a11yViolations()).toEqual([]);
  });
});

describe('download URLs', () => {
  test('only https, or http on this machine, is followed', () => {
    expect(safeDownloadUrl('https://objects.example.test/x?sig=1')).toBe('https://objects.example.test/x?sig=1');
    expect(safeDownloadUrl('http://127.0.0.1:9000/b/k')).toBe('http://127.0.0.1:9000/b/k');
    for (const bad of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'http://objects.example.test/x', 'blob:http://localhost/x']) {
      expect(() => safeDownloadUrl(bad)).toThrow();
    }
  });
});

describe('Mehr laden', () => {
  const mara = () => asSession(scenario('demo')['session']);

  function renderPaged(api: FilesApi) {
    return renderConsole('#/dateien', { ...withFiles(), files: { files: api, uploader: mockUploader(createMockFilesApi(mara())) } });
  }

  test('loads the next page once, however often it is clicked', async () => {
    const mock = createMockFilesApi(mara(), Date.now(), 1);
    const cursors: (string | undefined)[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api: FilesApi = {
      ...mock,
      list: async (query) => {
        cursors.push(query?.cursor);
        if (query?.cursor !== undefined) await gate;
        return mock.list(query);
      },
    };
    const user = userEvent.setup();
    renderPaged(api);
    expect(await screen.findByRole('rowheader', { name: 'Angebot Nordwerk 2027.pdf' })).toBeTruthy();
    expect(screen.getByText('1+ Dateien')).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Mehr laden' });
    await user.click(button);
    await user.click(button);
    release();
    expect(await screen.findByRole('rowheader', { name: 'Preisliste Q1.xlsx' })).toBeTruthy();
    expect(cursors.filter((c) => c !== undefined)).toHaveLength(1);
    expect(screen.getAllByRole('rowheader')).toHaveLength(2);
  });

  test('a page that fails to load says so', async () => {
    const mock = createMockFilesApi(mara(), Date.now(), 1);
    const api: FilesApi = {
      ...mock,
      list: (query) => (query?.cursor === undefined ? mock.list(query) : Promise.reject(new FilesApiError(500, 'internal', 'x'))),
    };
    const user = userEvent.setup();
    renderPaged(api);
    await user.click(await screen.findByRole('button', { name: 'Mehr laden' }));
    expect(await screen.findByText('Laden fehlgeschlagen.')).toBeTruthy();
  });
});
