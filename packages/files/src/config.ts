import { isScriptable, MIN_PART_BYTES } from './client.ts';
import { checkRoot } from './keys.ts';

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

/** Where the objects live. Any S3-compatible store: set `endpoint` for anything but AWS. */
export interface S3Settings {
  /** `https://s3.example.test`; leave out for AWS. */
  readonly endpoint?: string;
  /**
   * The endpoint the browser reaches, if it differs from `endpoint` (the server
   * talks to an internal address, the browser to a public one). Presigned URLs
   * are signed for this host.
   */
  readonly publicEndpoint?: string;
  readonly region: string;
  readonly bucket: string;
  /** `https://endpoint/bucket/key` instead of `https://bucket.endpoint/key`. Most non-AWS stores want this. */
  readonly forcePathStyle: boolean;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

export interface Limits {
  /** The largest file accepted, in bytes. */
  readonly maxFileBytes: number;
  /** Up to this size a file is one presigned PUT; above it a multipart upload. At most 5 GiB (S3's limit for one PUT). */
  readonly multipartThresholdBytes: number;
  /** The part size of multipart uploads, at least 5 MiB. */
  readonly partBytes: number;
  /** Accepted content types: exact (`application/pdf`) or a family (`image/*`). */
  readonly allowedTypes: readonly string[];
  /** Exact types a download may show in the browser instead of saving it; no families. Others are always attachments. */
  readonly inlineTypes: readonly string[];
}

export interface Expiries {
  /** Lifetime of a presigned upload request (one PUT or one part), in seconds. */
  readonly uploadSeconds: number;
  /** Lifetime of a presigned download, in seconds. */
  readonly downloadSeconds: number;
  /** How long a pending upload may take from start to complete, in seconds; then it is refused and swept. */
  readonly uploadWindowSeconds: number;
}

export interface FilesConfig {
  readonly s3: S3Settings;
  /** A root prefix for every key, such as `files`; empty for none. */
  readonly keyPrefix: string;
  readonly limits: Limits;
  readonly expiries: Expiries;
  /** The quota per tenant in bytes when the app gives no `quotaBytes` hook. */
  readonly tenantQuotaBytes: number;
}

/**
 * Types accepted when `FILES_ALLOWED_TYPES` is not set: common documents and
 * media. Never HTML, XML (SVG included) or scripts, which run in the browser
 * when opened from the store's origin.
 */
export const DEFAULT_ALLOWED_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
];

/** Types a browser may show inline: images it cannot run, PDF and plain text. */
export const DEFAULT_INLINE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'application/pdf', 'text/plain'];


export const DEFAULT_LIMITS: Limits = {
  maxFileBytes: 5 * GiB,
  multipartThresholdBytes: 64 * MiB,
  partBytes: 16 * MiB,
  allowedTypes: DEFAULT_ALLOWED_TYPES,
  inlineTypes: DEFAULT_INLINE_TYPES,
};

export const DEFAULT_EXPIRIES: Expiries = { uploadSeconds: 300, downloadSeconds: 60, uploadWindowSeconds: 24 * 3600 };

/** Throws if limits or expiries are out of range. */
export function checkConfig(config: FilesConfig): FilesConfig {
  const { limits, expiries } = config;
  checkRoot(config.keyPrefix);
  if (config.s3.bucket === '') throw new Error('files: the bucket is missing');
  if (!(limits.maxFileBytes > 0)) throw new Error('files: maxFileBytes must be positive');
  if (!(limits.multipartThresholdBytes > 0 && limits.multipartThresholdBytes <= 5 * GiB)) throw new Error('files: multipartThresholdBytes must be between 1 byte and 5 GiB');
  if (!(limits.partBytes >= MIN_PART_BYTES)) throw new Error('files: partBytes must be at least 5 MiB');
  if (limits.allowedTypes.length === 0) throw new Error('files: allowedTypes is empty, so nothing could be uploaded');
  if (limits.inlineTypes.some((t) => t.includes('*'))) throw new Error('files: inlineTypes takes exact types only, no families');
  if (limits.inlineTypes.some(isScriptable)) throw new Error('files: HTML, XML (SVG and every +xml type) and scripts are never served inline');
  // AWS caps presigned URLs at 7 days; short is the point.
  if (!(expiries.uploadSeconds >= 1 && expiries.uploadSeconds <= 3600)) throw new Error('files: uploadSeconds must be 1 to 3600');
  if (!(expiries.downloadSeconds >= 1 && expiries.downloadSeconds <= 3600)) throw new Error('files: downloadSeconds must be 1 to 3600');
  if (!(expiries.uploadWindowSeconds >= expiries.uploadSeconds)) throw new Error('files: uploadWindowSeconds must be at least uploadSeconds');
  if (!(config.tenantQuotaBytes >= 0)) throw new Error('files: tenantQuotaBytes must not be negative');
  return config;
}

type Env = Readonly<Record<string, string | undefined>>;

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (value === undefined || value === '') throw new Error(`files: ${name} is not set`);
  return value;
}

function optional(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

function whole(env: Env, name: string, fallback?: number): number {
  const value = optional(env, name);
  if (value === undefined) {
    if (fallback === undefined) throw new Error(`files: ${name} is not set`);
    return fallback;
  }
  if (!/^\d{1,15}$/.test(value)) throw new Error(`files: ${name} must be a whole number`);
  return Number(value);
}

function list(env: Env, name: string, fallback: readonly string[]): readonly string[] {
  const value = optional(env, name);
  return value === undefined ? fallback : value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
}

function flag(env: Env, name: string, fallback: boolean): boolean {
  const value = optional(env, name);
  if (value === undefined) return fallback;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw new Error(`files: ${name} must be true or false`);
}

/**
 * The configuration from environment variables (see `files.env.example`).
 * Throws on anything missing or out of range, so a bad deploy fails at start.
 */
export function filesConfigFromEnv(env: Env = process.env): FilesConfig {
  const endpoint = optional(env, 'FILES_S3_ENDPOINT');
  const publicEndpoint = optional(env, 'FILES_S3_PUBLIC_ENDPOINT');
  return checkConfig({
    s3: {
      ...(endpoint === undefined ? {} : { endpoint }),
      ...(publicEndpoint === undefined ? {} : { publicEndpoint }),
      region: required(env, 'FILES_S3_REGION'),
      bucket: required(env, 'FILES_S3_BUCKET'),
      forcePathStyle: flag(env, 'FILES_S3_FORCE_PATH_STYLE', endpoint !== undefined),
      accessKeyId: required(env, 'FILES_S3_ACCESS_KEY_ID'),
      secretAccessKey: required(env, 'FILES_S3_SECRET_ACCESS_KEY'),
    },
    keyPrefix: optional(env, 'FILES_KEY_PREFIX') ?? '',
    limits: {
      maxFileBytes: whole(env, 'FILES_MAX_FILE_BYTES', DEFAULT_LIMITS.maxFileBytes),
      multipartThresholdBytes: whole(env, 'FILES_MULTIPART_THRESHOLD_BYTES', DEFAULT_LIMITS.multipartThresholdBytes),
      partBytes: whole(env, 'FILES_PART_BYTES', DEFAULT_LIMITS.partBytes),
      allowedTypes: list(env, 'FILES_ALLOWED_TYPES', DEFAULT_LIMITS.allowedTypes),
      inlineTypes: list(env, 'FILES_INLINE_TYPES', DEFAULT_LIMITS.inlineTypes),
    },
    expiries: {
      uploadSeconds: whole(env, 'FILES_UPLOAD_URL_SECONDS', DEFAULT_EXPIRIES.uploadSeconds),
      downloadSeconds: whole(env, 'FILES_DOWNLOAD_URL_SECONDS', DEFAULT_EXPIRIES.downloadSeconds),
      uploadWindowSeconds: whole(env, 'FILES_UPLOAD_WINDOW_SECONDS', DEFAULT_EXPIRIES.uploadWindowSeconds),
    },
    tenantQuotaBytes: whole(env, 'FILES_TENANT_QUOTA_BYTES'),
  });
}
