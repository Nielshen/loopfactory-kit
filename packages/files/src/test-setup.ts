/** Shared setup for this package's tests: a fake S3, the real S3 adapter on it, a service. */
import type { Authorize, Principal } from './authorize.ts';
import { DEFAULT_EXPIRIES, DEFAULT_LIMITS, type FilesConfig } from './config.ts';
import { memoryFileRepository, type FileRepository } from './repository.ts';
import { createFilesService, type FilesEvent, type FilesServiceOptions } from './service.ts';
import { s3ObjectStore } from './storage.ts';
import { startFakeS3, type FakeS3Options } from './testing/fake-s3.ts';

export const MiB = 1024 * 1024;

export const alice: Principal = { tenant: 'acme', subject: 'alice', roles: ['member'] };
export const bob: Principal = { tenant: 'acme', subject: 'bob', roles: ['member'] };
export const admin: Principal = { tenant: 'acme', subject: 'root', roles: ['admin'] };
export const mallory: Principal = { tenant: 'other', subject: 'mallory', roles: ['admin'] };

/** Own files, or every file of the tenant for admins. */
export const ownOrAdmin: Authorize = ({ principal, owner }) => owner === principal.subject || principal.roles?.includes('admin') === true;

export function testConfig(change: Partial<FilesConfig> = {}): Pick<FilesConfig, 'keyPrefix' | 'limits' | 'expiries' | 'tenantQuotaBytes'> {
  return {
    keyPrefix: 'files',
    limits: { ...DEFAULT_LIMITS, multipartThresholdBytes: 8 * MiB, partBytes: 5 * MiB },
    expiries: DEFAULT_EXPIRIES,
    tenantQuotaBytes: 100 * MiB,
    ...change,
  };
}

export function setup(options: Partial<FilesServiceOptions> & { fake?: FakeS3Options; repository?: FileRepository } = {}) {
  const fake = startFakeS3(options.fake);
  const store = s3ObjectStore(fake.settings);
  const repository = options.repository ?? memoryFileRepository();
  const events: FilesEvent[] = [];
  const service = createFilesService({
    config: testConfig(),
    store,
    repository,
    authorize: ownOrAdmin,
    onEvent: (e) => {
      events.push(e);
    },
    ...options,
  });
  return { fake, store, repository, service, events };
}

export function bytes(size: number, fill = 7): Uint8Array<ArrayBuffer> {
  return new Uint8Array(size).fill(fill);
}

/** Sends a presigned request the way a browser would: the signed headers plus the body. */
export function send(presigned: { url: string; headers: Readonly<Record<string, string>> }, method: string, body?: Uint8Array<ArrayBuffer> | string, headers: Record<string, string> = {}) {
  return fetch(presigned.url, { method, headers: { ...presigned.headers, ...headers }, ...(body === undefined ? {} : { body }) });
}

export function completeXml(parts: readonly { partNumber: number; etag: string }[]): string {
  return `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
}
