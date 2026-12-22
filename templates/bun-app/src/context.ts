import type { Sql, Transaction } from "./kit/db.ts";
import { endpoints } from "./kit/endpoint.ts";
import type { Http } from "./kit/http.ts";

/** What every handler gets beside its input. Made for each request in `server.ts`. */
export interface Context {
  readonly sql: Sql;
  /** Several statements, all or nothing: `transaction(async ({ sql }) => ...)`. */
  readonly transaction: <T>(run: (tx: Transaction) => Promise<T>) => Promise<T>;
  /** Outgoing requests, to the hosts in app.toml only. */
  readonly http: Http;
}

export const endpoint = endpoints<Context>();
