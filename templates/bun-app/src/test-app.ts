/** The whole app for a test: its own database, a port, and the typed client. Never part of the image. */
import { type Client, createClient } from "./kit/client.ts";
import { connect, type Database } from "./kit/db.ts";
import type { Http } from "./kit/http.ts";
import { migrate } from "./kit/migrate.ts";
import { startPostgres } from "./kit/testing.ts";
import type { Api } from "./routes.ts";
import { createApp, createServer } from "./server.ts";

export interface TestApp {
  readonly api: Client<Api>;
  readonly url: string;
  readonly db: Database;
  close(): Promise<void>;
}

/** `http` stands in for the outside world; by default nothing is reachable. */
export async function startTestApp(http: Http = async (url) => Promise.reject(new Error(`no fake for ${url}`))): Promise<TestApp> {
  const postgres = await startPostgres();
  const db = connect({ DATABASE_URL: postgres.url });
  await migrate(db);
  const server = createServer(createApp(db, http), { port: 0, hostname: "127.0.0.1" });
  const url = `http://127.0.0.1:${server.port}`;
  return {
    api: createClient<Api>(url),
    url,
    db,
    async close() {
      await server.stop(true);
      await db.close();
      await postgres.close();
    },
  };
}
