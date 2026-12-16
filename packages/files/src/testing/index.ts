/** Test doubles: an in-process S3-compatible server and SigV4 verification. Not for production. */
export { startFakeS3, type FakeS3, type FakeS3Options, type MultipartUpload, type StoredObject } from './fake-s3.ts';
export { uriEncode, verifySigV4, type Verdict } from './sigv4.ts';
export { memoryFileRepository } from '../repository.ts';
