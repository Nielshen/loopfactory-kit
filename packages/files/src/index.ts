/**
 * @loopfactory/files: customer files on any S3-compatible store. The server
 * presigns uploads and downloads for files it registered itself, under a key
 * it chose inside the tenant's prefix, after the app's `authorize` hook said
 * yes and the tenant's quota has room. The browser talks to the store
 * directly; the bytes never pass the app.
 */
export { allowed, denyAll, ownFilesOrAdmin, type AccessRequest, type Authorize, type FileAction, type Principal } from './authorize.ts';
export * from './client.ts';
export {
  checkConfig,
  DEFAULT_ALLOWED_TYPES,
  DEFAULT_EXPIRIES,
  DEFAULT_INLINE_TYPES,
  DEFAULT_LIMITS,
  filesConfigFromEnv,
  type Expiries,
  type FilesConfig,
  type Limits,
  type S3Settings,
} from './config.ts';
export { FilesError, type FilesErrorCode } from './errors.ts';
export { createFilesHandler, type FilesHandlerOptions } from './http.ts';
export { cleanName, incomingKey, isFileId, isSegment, newFileId, objectKey, ownerPrefix, tenantPrefix } from './keys.ts';
export { checkUpload, contentDisposition, mayShowInline, usesMultipart, type CheckedUpload } from './limits.ts';
export { migrate, migrationSql, postgresFileRepository, type SqlClient, type SqlQueryable } from './postgres.ts';
export { chargedBytes, ERASED_NAME, memoryFileRepository, type FileRecord, type FileRepository, type ListCursor, type ListOptions, type NewFile, type RecordStatus } from './repository.ts';
export { createFilesService, toView, type FilesEvent, type FilesService, type FilesServiceOptions } from './service.ts';
export { s3ObjectStore, type ObjectHead, type ObjectStore, type PresignedOp, type PresignOp } from './storage.ts';
