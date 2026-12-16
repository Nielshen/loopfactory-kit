import { describe, expect, test } from 'bun:test';
import { MAX_PARTS, MIN_PART_BYTES, partCountFor, partLength, partSizeFor, typeAllowed } from './client.ts';
import { checkConfig, DEFAULT_LIMITS, filesConfigFromEnv } from './config.ts';
import { FilesError } from './errors.ts';
import { checkUpload, contentDisposition, mayShowInline, usesMultipart } from './limits.ts';

const MiB = 1024 * 1024;
const limits = { ...DEFAULT_LIMITS, maxFileBytes: 100 * MiB, allowedTypes: ['image/*', 'application/pdf'] };

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof FilesError ? error.code : 'other';
  }
  return undefined;
}

describe('upload limits', () => {
  test('accepts what fits and cleans it', () => {
    expect(checkUpload(limits, { name: 'a/b/Foto.PNG', size: 10, type: 'Image/PNG' })).toEqual({ name: 'Foto.PNG', size: 10, type: 'image/png' });
    expect(checkUpload(limits, { name: 'leer.pdf', size: 0, type: 'application/pdf' }).size).toBe(0);
    expect(checkUpload(limits, { name: 'max.pdf', size: 100 * MiB, type: 'application/pdf' }).size).toBe(100 * MiB);
  });

  test('refuses files above the limit', () => {
    expect(code(() => checkUpload(limits, { name: 'x.pdf', size: 100 * MiB + 1, type: 'application/pdf' }))).toBe('too_large');
  });

  test.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2, '10', null])('refuses size %p', (size) => {
    expect(code(() => checkUpload(limits, { name: 'x.pdf', size, type: 'application/pdf' }))).toBe('invalid');
  });

  test.each(['text/html', 'image/svg+xml', 'application/javascript', '', 'image', 'image/', '*/*', 'application/pdf; charset=x', 'image/png\r\nx-amz-acl: public-read'])(
    'refuses type %p',
    (type) => {
      expect(code(() => checkUpload(limits, { name: 'x', size: 1, type }))).toBe('type_not_allowed');
    },
  );

  test('type patterns: exact or a whole family, nothing else', () => {
    expect(typeAllowed('image/png', ['image/*'])).toBe(true);
    expect(typeAllowed('image/', ['image/*'])).toBe(false);
    expect(typeAllowed('imagex/png', ['image/*'])).toBe(false);
    expect(typeAllowed('application/pdf', ['application/pdf'])).toBe(true);
    expect(typeAllowed('application/pdfx', ['application/pdf'])).toBe(false);
    expect(typeAllowed('text/plain', ['*'])).toBe(false);
    // A family never admits a type that runs script; it must be named.
    expect(typeAllowed('image/svg+xml', ['image/*'])).toBe(false);
    expect(typeAllowed('image/svg+xml', ['image/svg+xml'])).toBe(true);
    expect(typeAllowed('text/html', ['text/*'])).toBe(false);
  });

  test('the default list leaves out what runs in a browser', () => {
    for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/javascript', 'application/xml']) {
      expect(typeAllowed(type, DEFAULT_LIMITS.allowedTypes)).toBe(false);
    }
  });

  test('only safe types are shown inline', () => {
    expect(mayShowInline(DEFAULT_LIMITS, 'image/png')).toBe(true);
    expect(mayShowInline(DEFAULT_LIMITS, 'application/pdf')).toBe(true);
    expect(mayShowInline(DEFAULT_LIMITS, 'video/mp4')).toBe(false);
    expect(() => checkConfig({ ...validConfig(), limits: { ...DEFAULT_LIMITS, inlineTypes: ['image/svg+xml'] } })).toThrow(/never served inline/);
  });

  test('multipart is chosen by size alone', () => {
    expect(usesMultipart(DEFAULT_LIMITS, DEFAULT_LIMITS.multipartThresholdBytes)).toBe(false);
    expect(usesMultipart(DEFAULT_LIMITS, DEFAULT_LIMITS.multipartThresholdBytes + 1)).toBe(true);
  });

  test('Content-Disposition cannot be broken out of', () => {
    expect(contentDisposition('attachment', 'Bericht "Mai".pdf')).toBe(`attachment; filename="Bericht _Mai_.pdf"; filename*=UTF-8''Bericht%20%22Mai%22.pdf`);
    const header = contentDisposition('inline', 'ä\r\nSet-Cookie: x=1;.png');
    expect(header).not.toMatch(/[\r\n]/);
    expect(header.startsWith('inline; filename="')).toBe(true);
  });
});

describe('part sizes', () => {
  // The rule of @uppy/aws-s3 6 (S3Uploader): max(getChunkSize, 5 MiB), then raised to stay within 10,000 parts.
  const uppyChunk = (size: number, chunk: number) => {
    let c = Math.max(chunk, MIN_PART_BYTES);
    if (Math.ceil(size / c) > MAX_PARTS) c = Math.ceil(size / MAX_PARTS);
    return c;
  };

  test.each([1, 5 * MiB, 64 * MiB + 1, 5 * 1024 * MiB, 200 * 1024 * MiB, 5 * 1024 * 1024 * MiB])('agrees with Uppy for %p bytes', (size) => {
    expect(partSizeFor(size, 16 * MiB)).toBe(uppyChunk(size, 16 * MiB));
    expect(partSizeFor(size, 1)).toBe(uppyChunk(size, 1));
  });

  test.each([5 * MiB, 64 * MiB + 1, 99 * MiB + 7, 200 * 1024 * MiB + 3])('parts of %p bytes add up and stay within S3 rules', (size) => {
    const count = partCountFor(size, 16 * MiB);
    expect(count).toBeLessThanOrEqual(MAX_PARTS);
    let total = 0;
    for (let n = 1; n <= count; n++) {
      const length = partLength(size, 16 * MiB, n) ?? -1;
      if (n < count) expect(length).toBeGreaterThanOrEqual(MIN_PART_BYTES);
      expect(length).toBeGreaterThan(0);
      total += length;
    }
    expect(total).toBe(size);
  });

  test('there is no part 0, no part past the last and no fractional part', () => {
    expect(partLength(20 * MiB, 5 * MiB, 0)).toBeUndefined();
    expect(partLength(20 * MiB, 5 * MiB, 5)).toBeUndefined();
    expect(partLength(20 * MiB, 5 * MiB, 1.5)).toBeUndefined();
    expect(partLength(20 * MiB, 5 * MiB, 4)).toBe(5 * MiB);
  });
});

function validConfig() {
  return filesConfigFromEnv(ENV);
}

const ENV = {
  FILES_S3_ENDPOINT: 'https://s3.example.test',
  FILES_S3_REGION: 'eu-test-1',
  FILES_S3_BUCKET: 'files',
  FILES_S3_ACCESS_KEY_ID: 'id',
  FILES_S3_SECRET_ACCESS_KEY: 'secret',
  FILES_TENANT_QUOTA_BYTES: '1073741824',
};

describe('configuration from the environment', () => {
  test('reads the settings and fills in safe defaults', () => {
    const config = filesConfigFromEnv(ENV);
    expect(config.s3).toEqual({ endpoint: 'https://s3.example.test', region: 'eu-test-1', bucket: 'files', forcePathStyle: true, accessKeyId: 'id', secretAccessKey: 'secret' });
    expect(config.limits).toEqual(DEFAULT_LIMITS);
    expect(config.expiries).toEqual({ uploadSeconds: 300, downloadSeconds: 60, uploadWindowSeconds: 86400 });
    expect(config.tenantQuotaBytes).toBe(1073741824);
  });

  test('AWS needs no endpoint and uses virtual-hosted style', () => {
    const { FILES_S3_ENDPOINT: _, ...aws } = ENV;
    expect(filesConfigFromEnv(aws).s3.forcePathStyle).toBe(false);
    expect(filesConfigFromEnv(aws).s3.endpoint).toBeUndefined();
  });

  test('overrides limits, types and expiries', () => {
    const config = filesConfigFromEnv({ ...ENV, FILES_ALLOWED_TYPES: 'image/*, Application/PDF', FILES_MAX_FILE_BYTES: '1000', FILES_DOWNLOAD_URL_SECONDS: '30', FILES_S3_PUBLIC_ENDPOINT: 'https://files.example.test', FILES_KEY_PREFIX: 'apps/shop' });
    expect(config.limits.allowedTypes).toEqual(['image/*', 'application/pdf']);
    expect(config.limits.maxFileBytes).toBe(1000);
    expect(config.expiries.downloadSeconds).toBe(30);
    expect(config.s3.publicEndpoint).toBe('https://files.example.test');
    expect(config.keyPrefix).toBe('apps/shop');
  });

  test.each([
    ['FILES_S3_BUCKET', ''],
    ['FILES_S3_SECRET_ACCESS_KEY', undefined],
    ['FILES_TENANT_QUOTA_BYTES', undefined],
    ['FILES_TENANT_QUOTA_BYTES', '-1'],
    ['FILES_MAX_FILE_BYTES', '1e9'],
    ['FILES_PART_BYTES', '1024'],
    ['FILES_MULTIPART_THRESHOLD_BYTES', String(6 * 1024 * MiB)],
    ['FILES_UPLOAD_URL_SECONDS', '86400'],
    ['FILES_ALLOWED_TYPES', ' , '],
    ['FILES_S3_FORCE_PATH_STYLE', 'yes'],
    ['FILES_KEY_PREFIX', '../escape'],
  ])('fails at start when %s is %p', (name, value) => {
    expect(() => filesConfigFromEnv({ ...ENV, [name]: value })).toThrow();
  });
});
