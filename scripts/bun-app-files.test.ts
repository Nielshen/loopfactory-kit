/** The step "Files" in the bun-app template's README: the files package on the template's database. */
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFilesHandler, createFilesService, migrationSql, postgresFileRepository } from '../packages/files/src/index.ts';
import { alice, ownOrAdmin, send, testConfig } from '../packages/files/src/test-setup.ts';
import { s3ObjectStore } from '../packages/files/src/storage.ts';
import { startFakeS3 } from '../packages/files/src/testing/index.ts';
import { connect } from '../templates/bun-app/src/kit/db.ts';
import { migrate } from '../templates/bun-app/src/kit/migrate.ts';
import { START_MS, startPostgres } from '../templates/bun-app/src/kit/testing.ts';

test('a file goes up, is listed and is deleted through the template database', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bun-app-files-'));
  const postgres = await startPostgres();
  const s3 = startFakeS3();
  const db = connect({ DATABASE_URL: postgres.url });
  try {
    await Bun.write(join(dir, '0001_files.sql'), await migrationSql());
    expect(await migrate(db, { dir, app: 'web' })).toEqual(['0001_files.sql']);

    const service = createFilesService({ config: testConfig(), store: s3ObjectStore(s3.settings), repository: postgresFileRepository(db), authorize: ownOrAdmin });
    const handler = createFilesHandler({ service, authenticate: async () => alice });
    const call = async (method: string, path: string, body?: object) => {
      const init = body === undefined ? { method } : { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } };
      const response = await handler(new Request(`http://app.test/api/files${path}`, init));
      const text = await response.text();
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
      return text === '' ? undefined : JSON.parse(text);
    };

    const { file, key } = await call('POST', '/uploads', { name: 'a.txt', size: 5, type: 'text/plain' });
    const signed = await call('POST', '/uploads/sign', { method: 'PUT', key });
    expect((await send(signed, 'PUT', 'hello', { 'content-type': 'text/plain' })).status).toBe(200);
    await call('POST', `/uploads/${file.id}/complete`);
    expect((await call('GET', '?owner=alice')).files).toMatchObject([{ id: file.id, name: 'a.txt', size: 5 }]);
    await call('DELETE', `/${file.id}`);
    expect((await call('GET', '?owner=alice')).files).toEqual([]);
  } finally {
    await db.close();
    await postgres.close();
    await s3.stop();
    await rm(dir, { recursive: true });
  }
}, START_MS);
