/**
 * `bun run dev`: the app with file watching and a database in memory, which
 * lives until you stop it. With DATABASE_URL set, that database instead.
 */
import { startPostgres } from "./testing.ts";

const url = process.env["DATABASE_URL"] ?? (await startPostgres()).url;
const app = Bun.spawn([process.execPath, "--watch", "src/server.ts"], {
  cwd: new URL("../..", import.meta.url).pathname,
  env: { ...process.env, DATABASE_URL: url },
  stdio: ["inherit", "inherit", "inherit"],
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => app.kill(signal));
process.exit(await app.exited);
