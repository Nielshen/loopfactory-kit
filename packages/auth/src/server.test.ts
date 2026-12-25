/**
 * The same over real connections: what Bun makes of the Host header, of cookies
 * and of a WebSocket, and what the bun-app template's database client makes of
 * the statements and their values.
 */
import { expect, test } from "bun:test";
import { createConnection } from "node:net";
import { connect } from "../../../templates/bun-app/src/kit/db.ts";
import { START_MS, startPostgres } from "../../../templates/bun-app/src/kit/testing.ts";
import { AuthError, authConfigFromEnv, createAuth } from "./index.ts";
import { member, MEMBERS, prepare, setup } from "./test-setup.ts";
import { FakeIssuer } from "./testing/index.ts";

prepare();

test("signing in, asking, writing and signing out through a server on this machine", async () => {
  let handler: (request: Request) => Promise<Response> = async () => new Response(null, { status: 503 });
  using server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => handler(request) });
  const origin = `http://localhost:${server.port}`;
  let answer: (url: URL, body: string) => Response | Promise<Response> = () => new Response(null, { status: 503 });
  using provider = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (request) => answer(new URL(request.url), await request.text()) });
  const issuer = new FakeIssuer({ issuer: `http://127.0.0.1:${provider.port}`, redirectUris: [`${origin}/auth/callback`] });
  answer = (url, body) => issuer.fetch(url.href, { body });
  const { keyFile } = setup();
  const postgres = await startPostgres();
  await postgres.pglite.exec(await Bun.file(new URL("../migrations/0001_auth.sql", import.meta.url)).text());
  const database = connect({ DATABASE_URL: postgres.url });
  await Bun.write(keyFile, issuer.newClientKey());
  const auth = createAuth({
    config: authConfigFromEnv({
      OIDC_ISSUER: issuer.issuer,
      OIDC_CLIENT_ID: issuer.clientId,
      OIDC_CLIENT_KEY_FILE: keyFile,
      OIDC_PROJECT: MEMBERS.project,
      OIDC_ORGANISATION: MEMBERS.organisation,
      AUTH_HOSTS: `localhost:${server.port}`,
    }),
    sql: database,
  });
  handler = async (request) => {
    try {
      const own = await auth.handle(request);
      if (own !== undefined) return own;
      const session = await auth.session(request);
      return Response.json({ user: session?.user.id ?? null, roles: session?.roles, since: session?.signedInAt instanceof Date });
    } catch (error) {
      if (error instanceof AuthError) return error.response();
      throw error;
    }
  };

  const at = `http://127.0.0.1:${server.port}`;
  const send = (path: string, headers: Record<string, string> = {}, method = "GET") =>
    fetch(at + path, { method, redirect: "manual", headers: { host: `localhost:${server.port}`, ...headers } });
  const cookieOf = (response: Response) => (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

  // The address itself is no host of the app.
  expect((await fetch(`${at}/auth/login`, { redirect: "manual" })).status).toBe(400);
  const login = await send("/auth/login?return_to=/items");
  const back = new URL(issuer.signIn(login.headers.get("location") ?? "", member("zoë ' \"", ["owner", "member"])));
  const signedIn = await send(back.pathname + back.search, { cookie: cookieOf(login) });
  expect([signedIn.status, signedIn.headers.get("location")]).toEqual([303, `${origin}/items`]);
  const cookie = cookieOf(signedIn);
  const asked = { user: "zoë ' \"", roles: ["owner", "member"], since: true };
  expect(await (await send("/items", { cookie })).json()).toEqual(asked);
  expect(await (await send("/items", { cookie, origin }, "POST")).json()).toEqual(asked);
  expect((await send("/items", { cookie, origin: "http://localhost:1" }, "POST")).status).toBe(403);
  expect((await send("/live", { cookie, connection: "upgrade", upgrade: "websocket", origin: "http://localhost:1" })).status).toBe(403);

  // The bytes of the Cookie header as they arrive: a name with any other sign beside it is another cookie.
  const line = async (value: Buffer) => {
    const socket = createConnection(server.port ?? 0, "127.0.0.1");
    socket.write(Buffer.concat([Buffer.from(`GET /items HTTP/1.1\r\nHost: localhost:${server.port}\r\nConnection: close\r\nCookie: `), value, Buffer.from("\r\n\r\n")]));
    let answer = "";
    for await (const chunk of socket) answer += String(chunk);
    return answer;
  };
  const [name = "", value = ""] = cookie.split("=");
  expect(await line(Buffer.from(cookie))).toContain('"since":true');
  for (const bytes of [[0xa0], [0xc2, 0xa0], [0xe2, 0x80, 0x80], [0xef, 0xbb, 0xbf], [0x0b], [0x0c], [0x85]]) {
    const sign = Buffer.from(bytes);
    for (const planted of [[sign, `${name}=${value}`], [name, sign, `=${value}`]]) {
      const parts = Buffer.concat([Buffer.from("a=b; "), ...planted.map((part) => Buffer.from(part as string))]);
      expect([bytes, (await line(parts)).includes('"since":true')]).toEqual([bytes, false]);
    }
  }

  expect((await send("/auth/logout", { cookie, origin }, "POST")).status).toBe(200);
  expect(await (await send("/items", { cookie })).json()).toEqual({ user: null, since: false });

  // An issuer that sends the code on to another address does not get its way.
  answer = (url, body) => (url.pathname === "/token" ? Response.redirect(`${provider.url.origin}/elsewhere`, 307) : issuer.fetch(url.href, { body }));
  const second = await send("/auth/login");
  const again = new URL(issuer.signIn(second.headers.get("location") ?? "", member("alice")));
  expect((await send(again.pathname + again.search, { cookie: cookieOf(second) })).status).toBe(503);
  expect(issuer.calls.filter((call) => call.endsWith("/elsewhere"))).toEqual([]);

  await database.close();
  await postgres.close();
}, START_MS);
