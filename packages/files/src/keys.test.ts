import { describe, expect, test } from 'bun:test';
import { FilesError } from './errors.ts';
import { checkRoot, cleanName, isFileId, newFileId, objectKey, ownerPrefix, segment, tenantPrefix } from './keys.ts';

const id = '0b0c6f1e-6f39-4d6a-9a43-2a7f5c1d9e10';

describe('object keys', () => {
  test('a key is root / tenant / owner / file id', () => {
    expect(objectKey('files', 'acme', 'alice', id)).toBe(`files/tenants/acme/owners/alice/${id}`);
    expect(objectKey('', 'acme', 'alice', id)).toBe(`tenants/acme/owners/alice/${id}`);
  });

  test('every key lies inside its tenant and owner prefix', () => {
    for (let i = 0; i < 200; i++) {
      const key = objectKey('files', 'acme', 'alice', newFileId());
      expect(key.startsWith(ownerPrefix('files', 'acme', 'alice'))).toBe(true);
      expect(key.startsWith(tenantPrefix('files', 'acme'))).toBe(true);
      expect(key.split('/')).toHaveLength(6);
    }
  });

  test.each(['', '..', '.', 'a/b', 'a\\b', '../acme', 'acme/..', '-acme', 'ac me', 'äcme', 'a'.repeat(129), 'a.b', 'a%2f'])('refuses %p as tenant or owner', (bad) => {
    expect(() => segment(bad, 'tenant')).toThrow(FilesError);
    expect(() => objectKey('files', bad, 'alice', id)).toThrow(FilesError);
    expect(() => objectKey('files', 'acme', bad, id)).toThrow(FilesError);
  });

  test('accepts ids from identity providers', () => {
    for (const ok of ['acme', '271828182845904523', 'team_7', 'a-b-c', 'A'.repeat(128)]) expect(segment(ok, 'owner')).toBe(ok);
  });

  test('the file id must be a server-made UUID, never a name', () => {
    expect(isFileId(newFileId())).toBe(true);
    for (const bad of ['report.pdf', '../x', id.toUpperCase(), `${id}/x`]) {
      expect(isFileId(bad)).toBe(false);
      expect(() => objectKey('files', 'acme', 'alice', bad)).toThrow(FilesError);
    }
  });

  test('the configured root prefix is checked too', () => {
    for (const ok of ['', 'files', 'apps/shop', 'a/b/c/d']) expect(checkRoot(ok)).toBe(ok);
    for (const bad of ['../x', '/files', 'files/', 'a//b', 'a/../b', 'a/b/c/d/e', 'fi les']) expect(() => checkRoot(bad)).toThrow();
  });
});

describe('display names', () => {
  test('keep only the last path segment, without control characters', () => {
    expect(cleanName('C:\\Users\\a\\report.pdf')).toBe('report.pdf');
    expect(cleanName('../../etc/passwd')).toBe('passwd');
    expect(cleanName(' Rechnung\u0000\n Mai.pdf ')).toBe('Rechnung Mai.pdf');
    expect(cleanName('Übersicht – 2026.xlsx')).toBe('Übersicht – 2026.xlsx');
  });

  test('are cut at 255 characters', () => {
    expect(Array.from(cleanName('ä'.repeat(300)))).toHaveLength(255);
  });

  test.each(['', '   ', '..', '.', 'a/', '\u0000'])('refuse %p', (bad) => {
    expect(() => cleanName(bad)).toThrow(FilesError);
  });
});
