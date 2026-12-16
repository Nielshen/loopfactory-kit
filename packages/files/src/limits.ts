import { isScriptable, typeAllowed } from './client.ts';
import type { Limits } from './config.ts';
import { FilesError } from './errors.ts';
import { cleanName } from './keys.ts';

/** `type/subtype`, lower case, no parameters: what S3 stores and the browser gets back. */
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;

export interface CheckedUpload {
  readonly name: string;
  readonly size: number;
  readonly type: string;
}

/** Checks an upload against the limits and returns it cleaned; throws `FilesError` otherwise. */
export function checkUpload(limits: Limits, upload: { name: unknown; size: unknown; type: unknown }): CheckedUpload {
  if (typeof upload.name !== 'string') throw new FilesError('invalid', 'name must be a string');
  if (typeof upload.size !== 'number' || !Number.isSafeInteger(upload.size) || upload.size < 0) throw new FilesError('invalid', 'size must be a whole number of bytes');
  if (typeof upload.type !== 'string') throw new FilesError('invalid', 'type must be a string');
  const name = cleanName(upload.name);
  if (upload.size > limits.maxFileBytes) throw new FilesError('too_large', `the file is larger than ${limits.maxFileBytes} bytes`);
  const type = upload.type.trim().toLowerCase();
  if (!MIME.test(type)) throw new FilesError('type_not_allowed', 'the content type is missing or malformed');
  if (!typeAllowed(type, limits.allowedTypes)) throw new FilesError('type_not_allowed', `${type} is not accepted`);
  return { name, size: upload.size, type };
}

/** Whether a stored file may be shown in the browser rather than saved: exact, listed, never scriptable. */
export function mayShowInline(limits: Limits, type: string): boolean {
  const t = type.toLowerCase();
  return !isScriptable(t) && limits.inlineTypes.some((i) => i.trim().toLowerCase() === t);
}

/** Single PUT or multipart: decided by size alone, the same rule in browser and server. */
export function usesMultipart(limits: Limits, size: number): boolean {
  return size > limits.multipartThresholdBytes;
}

/**
 * `attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`: an
 * ASCII fallback plus the exact name, so no name can break out of the header.
 */
export function contentDisposition(kind: 'attachment' | 'inline', name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const exact = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${exact}`;
}
