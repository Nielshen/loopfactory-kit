/**
 * `@loopfactory/console-protocol`: the console's capability protocol, v1.
 * Wire types, subjects and headers, error codes, the op list, the
 * permission table and guards. Safe for the browser; the scenario
 * catalogue's loader is the separate entry `@loopfactory/console-protocol/scenarios`.
 */
export type * from "./types.ts";
export {
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  OPS,
  OP_IDS,
  PAGE_LIMITS,
  PERMISSION_ROWS,
  PROTOCOL_REVISION,
  REPLY_WITHIN_MS,
  ROLES,
  STABLE_OPS,
  allowed,
  isOpId,
  opSpec,
  permissionRow,
  permissionsFor,
} from "./ops.ts";
export {
  CAPABILITIES,
  HEADERS,
  PROTOCOL_MAJOR,
  SUBJECT_PREFIX,
  exportSubject,
  exportWildcard,
  importSubject,
  localSubject,
  parseExportSubject,
  parseLocalSubject,
} from "./subjects.ts";
export type { ExportCall } from "./subjects.ts";
export { guardError, guardReply, guardRequest, isErrorReply } from "./guards.ts";
export type { GuardProblem, GuardResult } from "./guards.ts";
