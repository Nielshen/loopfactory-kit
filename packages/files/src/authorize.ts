import type { FileRecord } from './repository.ts';

/** Who is calling: from the app's own authentication, never from the request body. */
export interface Principal {
  /** The tenant (organisation) the session belongs to; every key and query is scoped to it. */
  readonly tenant: string;
  /** The user or agent id, the default owner of what it uploads. */
  readonly subject: string;
  readonly roles?: readonly string[];
}

export type FileAction = 'upload' | 'list' | 'download' | 'delete' | 'erase';

/** One question to the app: may `principal` do `action`? */
export interface AccessRequest {
  readonly principal: Principal;
  readonly action: FileAction;
  /** Always the principal's tenant; there is no cross-tenant access. */
  readonly tenant: string;
  /** The owner concerned; `undefined` for listing every owner of the tenant. */
  readonly owner: string | undefined;
  /** The file, for everything but starting an upload, listing and erasing an owner. */
  readonly file?: FileRecord;
  /** For `upload` before the file exists: what is about to be uploaded. */
  readonly upload?: { readonly name: string; readonly size: number; readonly type: string };
}

/**
 * The app's rule for files. Called before every presigned URL, listing and
 * deletion. Only `true` allows; anything else, a thrown error included,
 * denies.
 */
export type Authorize = (request: AccessRequest) => boolean | Promise<boolean>;

/** The default: nobody may do anything until the app says otherwise. */
export const denyAll: Authorize = () => false;

/**
 * A common starting rule: everyone works on their own files, and the roles in
 * `admins` may act on every file of their tenant. Copy and adapt it.
 */
export function ownFilesOrAdmin(admins: readonly string[] = ['owner', 'admin']): Authorize {
  return ({ principal, owner }) => owner === principal.subject || (principal.roles ?? []).some((r) => admins.includes(r));
}

/** Asks `authorize` and turns every answer but `true`, and every error, into a denial. */
export async function allowed(authorize: Authorize, request: AccessRequest): Promise<boolean> {
  try {
    return (await authorize(request)) === true;
  } catch {
    return false;
  }
}
