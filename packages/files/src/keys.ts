import { FilesError } from './errors.ts';

/**
 * One segment of an object key: a tenant or owner id. Letters, digits, `_`
 * and `-`, 1 to 128 characters, starting with a letter or digit. No dots, so
 * no `..`, and no `/`, so a segment never leaves its prefix.
 */
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** An optional root prefix from the configuration, such as `files` or `apps/shop`. */
const ROOT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}(\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}){0,3}$/;

export function isSegment(value: string): boolean {
  return SEGMENT.test(value);
}

export function isFileId(value: string): boolean {
  return UUID.test(value);
}

/** Throws unless `value` is a valid key segment. */
export function segment(value: string, what: 'tenant' | 'owner'): string {
  if (!isSegment(value)) throw new FilesError('invalid', `${what} must be 1 to 128 letters, digits, "_" or "-"`);
  return value;
}

export function checkRoot(root: string): string {
  if (root !== '' && !ROOT.test(root)) throw new Error(`invalid key prefix "${root}": up to four segments of letters, digits, "_" or "-"`);
  return root;
}

/** The prefix every object of a tenant lives under. */
export function tenantPrefix(root: string, tenant: string): string {
  return `${root === '' ? '' : `${root}/`}tenants/${segment(tenant, 'tenant')}/`;
}

/** The prefix every object of one owner in a tenant lives under. */
export function ownerPrefix(root: string, tenant: string, owner: string): string {
  return `${tenantPrefix(root, tenant)}owners/${segment(owner, 'owner')}/`;
}

/**
 * The object key of a file: `[root/]tenants/<tenant>/owners/<owner>/<file id>`.
 * Built only on the server, from the authenticated tenant, a checked owner
 * and a random UUID; the file's name never enters the key.
 */
export function objectKey(root: string, tenant: string, owner: string, fileId: string): string {
  if (!isFileId(fileId)) throw new FilesError('invalid', 'file id must be a lower-case UUID');
  return `${ownerPrefix(root, tenant, owner)}${fileId}`;
}

/**
 * Where the browser PUTs a small file: `.../owners/<owner>/incoming/<file id>`.
 * On complete the server copies it to `objectKey`, a key the browser never
 * had a URL for, so a presigned PUT that is still valid cannot change the
 * verified bytes.
 */
export function incomingKey(root: string, tenant: string, owner: string, fileId: string): string {
  if (!isFileId(fileId)) throw new FilesError('invalid', 'file id must be a lower-case UUID');
  return `${ownerPrefix(root, tenant, owner)}incoming/${fileId}`;
}

/** A fresh file id. */
export function newFileId(): string {
  return crypto.randomUUID();
}

/**
 * A display name from what the browser sent: the last path segment, without
 * control characters, trimmed, at most 255 characters. It is stored and shown,
 * never used as a path.
 */
export function cleanName(name: string): string {
  // Lone surrogates become U+FFFD, so the name always encodes (Content-Disposition, JSON, Postgres).
  const wellFormed = name.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
  // oxlint-disable-next-line no-control-regex -- stripping control characters is the point
  const base = (wellFormed.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const cut = Array.from(base).slice(0, 255).join('');
  if (cut === '' || cut === '.' || cut === '..') throw new FilesError('invalid', 'the file needs a name');
  return cut;
}
