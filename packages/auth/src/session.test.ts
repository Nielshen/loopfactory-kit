import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { BROWSER_COOKIE, cookie, SESSION_COOKIE } from "./http.ts";
import { AuthError } from "./index.ts";
import { alice, Browser, failure, member, MINUTE, ORIGIN, prepare, setup } from "./test-setup.ts";

prepare();

const code = (error: unknown) => (error instanceof AuthError ? `${error.status} ${error.code}` : error);

describe("a request that can change something, with the user's cookie", () => {
  const foreign: Record<string, Record<string, string>> = {
    "from a neighbour under the same domain": { origin: "https://other.example.com", "sec-fetch-site": "same-site" },
    "from another site": { origin: "https://evil.example.net", "sec-fetch-site": "cross-site" },
    "without an Origin": {},
    "with an empty Origin": { origin: "" },
    "with the Origin of a page that hides itself": { origin: "null" },
    "from the app's other host": { origin: "https://www.example.com" },
    "over plain http": { origin: "http://hub.example.com" },
    "from another port": { origin: "https://hub.example.com:8443" },
    "with an Origin that only begins like ours": { origin: `${ORIGIN}.evil.example.net` },
    "with our Origin, but the browser says same-site": { origin: ORIGIN, "sec-fetch-site": "same-site" },
  };
  for (const [name, headers] of Object.entries(foreign)) {
    test(`${name}: refused, whatever the method, and the session goes on`, async () => {
      const world = setup();
      const browser = new Browser(world);
      await browser.signIn();
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const request = browser.request("/api/items", { method, headers });
        expect(code(await failure(world.auth.session(request)))).toBe("403 cross_site");
        expect(code(await failure(world.auth.requireRole(request, "member")))).toBe("403 cross_site");
      }
      expect((await browser.open("/auth/logout", { method: "POST", headers })).status).toBe(403);
      expect((await browser.session())?.user.id).toBe("alice");
    });
  }

  test("a WebSocket opened by a neighbour is refused, by the app's own page not", async () => {
    const world = setup();
    const browser = new Browser(world);
    await browser.signIn();
    const upgrade = { connection: "Upgrade", upgrade: "websocket" };
    const theirs = browser.request("/live", { headers: { ...upgrade, origin: "https://other.example.com" } });
    expect(code(await failure(world.auth.session(theirs)))).toBe("403 cross_site");
    expect((await world.auth.session(browser.request("/live", { headers: { ...upgrade, origin: ORIGIN } })))?.user.id).toBe("alice");
  });

  test("from the app's own page it goes through, also where the browser sends no Sec-Fetch-Site", async () => {
    const world = setup();
    const browser = new Browser(world);
    await browser.signIn();
    expect((await world.auth.session(browser.post("/api/items")))?.user.id).toBe("alice");
    expect((await world.auth.session(browser.request("/api/items", { method: "POST", headers: { origin: ORIGIN } })))?.user.id).toBe("alice");
  });

  test("at a host we do not know nothing goes through", async () => {
    const world = setup();
    const browser = new Browser(world, "https://evil.example.net");
    browser.cookies.set("__Host-session", "A".repeat(43));
    expect(code(await failure(world.auth.session(browser.post("/api/items"))))).toBe("403 cross_site");
  });

  test("without a cookie there is nothing to guard: nobody asks", async () => {
    const { auth } = setup();
    expect(await auth.session(new Request(`${ORIGIN}/api/items`, { method: "POST" }))).toBeUndefined();
  });
});

describe("a session", () => {
  test("ends after an hour without use, and lives on with it", async () => {
    const world = setup();
    const browser = new Browser(world);
    await browser.signIn();
    for (let i = 0; i < 3; i += 1) {
      world.later(59 * MINUTE);
      expect((await browser.session())?.user.id).toBe("alice");
    }
    world.later(60 * MINUTE);
    expect(await browser.session()).toBeUndefined();
  });

  test("ends twelve hours after the sign-in, whatever the use", async () => {
    const world = setup();
    const browser = new Browser(world);
    await browser.signIn();
    for (let i = 0; i < 23; i += 1) {
      world.later(30 * MINUTE);
      expect(await browser.session()).toBeDefined();
    }
    world.later(30 * MINUTE);
    expect(await browser.session()).toBeUndefined();
  });

  test("a shorter limit holds for sessions that are open already", async () => {
    const world = setup();
    const browser = new Browser(world);
    await browser.signIn();
    world.later(6 * MINUTE);
    const strict = setup({ idleMs: 5 * MINUTE, keyFile: world.keyFile }, { now: world.now });
    expect(await strict.auth.session(browser.request("/"))).toBeUndefined();
    expect(await browser.session()).toBeDefined();
  });

  test("is written to at most once a minute", async () => {
    const world = setup();
    const browser = new Browser(world);
    await browser.signIn();
    const seen = async () => (await world.database.query<{ at: Date }>("SELECT seen_at AS at FROM auth_sessions")).rows[0]?.at.getTime();
    const start = world.now();
    world.later(MINUTE - 1);
    await browser.session();
    expect(await seen()).toBe(start);
    world.later(1);
    await browser.session();
    expect(await seen()).toBe(world.now());
  });

  test("a made-up or broken cookie is nobody", async () => {
    const world = setup();
    const browser = new Browser(world);
    for (const value of ["A".repeat(43), "' OR 1=1 --", "", "A".repeat(100_000)]) {
      browser.cookies.set("__Host-session", value);
      expect(await browser.session()).toBeUndefined();
    }
  });

  test("is worth nothing under another issuer, client, project or organisation", async () => {
    const world = setup();
    const browser = new Browser(world);
    await browser.signIn();
    const members = { project: "project-1", organisation: "org-1" };
    const seenBy = async (config: object) => setup({ keyFile: world.keyFile, ...config }, { now: world.now }).auth.session(browser.request("/"));
    expect(await seenBy({})).toBeDefined();
    expect(await seenBy({ hosts: ["hub.example.com"] })).toBeDefined();
    expect(await seenBy({ issuer: "https://other.example.com" })).toBeUndefined();
    expect(await seenBy({ members: { ...members, project: "project-2" } })).toBeUndefined();
    expect(await seenBy({ members: { ...members, organisation: "org-2" } })).toBeUndefined();
    expect(await seenBy({ members: undefined })).toBeUndefined();
    writeFileSync(world.keyFile, JSON.stringify({ ...JSON.parse(world.issuer.newClientKey()), clientId: "client-2" }));
    expect(await seenBy({ clientId: "client-2" })).toBeUndefined();
  });

  test("a copy of the app whose clock is behind takes no time off it", async () => {
    const world = setup();
    const browser = new Browser(world);
    await browser.signIn();
    world.later(2 * MINUTE);
    const behind = world.now() - MINUTE / 2;
    // Both find the row stale, and the one behind writes last.
    const slow = setup({ keyFile: world.keyFile }, {
      now: () => behind,
      sql: {
        transaction: (run) => world.database.transaction(run),
        query: async <R>(text: string, params?: unknown[]) => {
          if (text.startsWith("UPDATE")) await browser.session();
          return world.database.query<R>(text, params);
        },
      },
    });
    await slow.auth.session(browser.request("/"));
    const { rows } = await world.database.query<{ at: Date }>("SELECT seen_at AS at FROM auth_sessions");
    expect(rows[0]?.at.getTime()).toBe(world.now());
  });

  test("the rows of sessions and sign-ins that ran out go at the next one", async () => {
    const world = setup();
    await new Browser(world).signIn();
    await new Browser(world).start();
    world.later(60 * MINUTE);
    await new Browser(world).signIn(member("bob"));
    expect([await world.count("auth_sessions"), await world.count("auth_sign_ins")]).toEqual([1, 0]);
  });

  test("endSessionsOf ends all of one user, and nobody else's", async () => {
    const world = setup();
    const [phone, laptop, bob] = [new Browser(world), new Browser(world), new Browser(world)];
    await phone.signIn();
    await laptop.signIn();
    await bob.signIn(member("bob"));
    expect(await world.auth.endSessionsOf("alice")).toBe(2);
    expect([await phone.session(), await laptop.session()]).toEqual([undefined, undefined]);
    expect((await bob.session())?.user.id).toBe("bob");
    expect(await world.auth.endSessionsOf("alice")).toBe(0);
  });
});

test("requireRole: one of the roles, 403 with others, 401 for nobody", async () => {
  const world = setup();
  const browser = new Browser(world);
  const ask = (...roles: [string, ...string[]]) => world.auth.requireRole(browser.request("/admin"), ...roles);
  expect(code(await failure(ask("member")))).toBe("401 unauthenticated");
  await browser.signIn(member("alice", ["member"]));
  expect((await ask("owner", "member")).user.id).toBe("alice");
  const error = await failure(ask("owner"));
  expect(code(error)).toBe("403 forbidden");
  const response = (error as AuthError).response();
  expect([response.status, await response.json()]).toEqual([403, { error: "forbidden" }]);
});

describe("reading a cookie", () => {
  const [own, other] = ["A".repeat(43), "B".repeat(43)];
  const read = (header: string, name: string) => cookie({ headers: { get: () => header } } as unknown as Request, name);
  /** As characters, and as the bytes of their UTF-8 form, each read as one character. */
  const SIGNS: Record<string, string> = {
    "no-break space": "\u00a0",
    "no-break space in UTF-8": "\u00c2\u00a0",
    "en quad": "\u2000",
    "en quad in UTF-8": "\u00e2\u0080\u0080",
    "byte order mark": "\ufeff",
    "byte order mark in UTF-8": "\u00ef\u00bb\u00bf",
    "vertical tab": "\u000b",
    "form feed": "\u000c",
    "next line": "\u0085",
  };
  for (const name of [SESSION_COOKIE, BROWSER_COOKIE]) {
    for (const [sign, character] of Object.entries(SIGNS)) {
      test(`${name}: with a ${sign} before or after it, a name is another one`, () => {
        for (const near of [`${character}${name}`, `${name}${character}`, ` ${character}${name}`, `${character} ${name}`]) {
          expect(read(`${near}=${other}`, name)).toBeUndefined();
          expect(read(`${near}=${other}; ${name}=${own}`, name)).toBe(own);
          expect(read(`${name}=${own}; ${near}=${other}`, name)).toBe(own);
        }
        // The same around the value.
        expect(read(`${name}=${character}${own}`, name)).toBeUndefined();
        expect(read(`${name}=${own}${character}`, name)).toBeUndefined();
      });
    }

    test(`${name}: the time grows with the length of the header, not with its square`, () => {
      const shapes = [
        (blanks: string) => `a${blanks}b=1`,
        (blanks: string) => `${name}=${own}${blanks}b`,
        (blanks: string) => `${name}=${blanks}b`,
        (blanks: string) => `${name}${blanks}=${own}`,
      ];
      expect(read(`${" \t".repeat(10_000)}${name}=${own}${" \t".repeat(10_000)}`, name)).toBe(own);
      for (const shape of shapes) {
        const [short, long] = [shape(" \t".repeat(100)), shape(" \t".repeat(10_000))];
        expect(read(long, name)).toBeUndefined();
        const best = (work: () => void) => Math.min(...Array.from({ length: 5 }, () => {
          const start = performance.now();
          work();
          return performance.now() - start;
        }));
        // As many blanks in both. By the square, the long one takes a hundred times as long.
        const many = best(() => { for (let i = 0; i < 100; i += 1) read(short, name); });
        expect(best(() => void read(long, name))).toBeLessThan(20 * many);
      }
    });

    test(`${name}: twice counts as none, also with the same value`, () => {
      expect(read(`${name}=${own}; ${name}=${other}`, name)).toBeUndefined();
      expect(read(`${name}=${own}; ${name}=${own}`, name)).toBeUndefined();
      expect(read(`${name}=${own}; ${name}=`, name)).toBeUndefined();
    });

    test(`${name}: space and tab around it are none of its own; the form is checked`, () => {
      expect(read(`a=b;\t ${name}=${own} \t;c`, name)).toBe(own);
      for (const value of ["", own.slice(1), `${own}A`, `"${own}"`, `${own.slice(1)}+`]) expect(read(`${name}=${value}`, name)).toBeUndefined();
      expect(read(`x${name}=${own}; ${name.toLowerCase()}=${own}`, name)).toBeUndefined();
    });
  }
});

describe("signing out", () => {
  const signOut = (browser: Browser) => browser.open("/auth/logout", { method: "POST", headers: { origin: ORIGIN, "sec-fetch-site": "same-origin" } });
  const next = async (response: Response) => /content="0;url=([^"]+)"/.exec(await response.text())?.[1]?.replaceAll("&amp;", "&");

  test("ends the session here and leads to the end of the one at the issuer, without a token", async () => {
    const world = setup();
    const browser = new Browser(world);
    await browser.signIn();
    const cookie = browser.cookies.get("__Host-session") ?? "";
    const response = await signOut(browser);
    expect([response.status, response.headers.get("clear-site-data"), response.headers.get("cache-control")]).toEqual([200, '"cache"', "no-store"]);
    const url = new URL((await next(response)) ?? "");
    expect([url.origin + url.pathname, Object.fromEntries(url.searchParams)]).toEqual([
      "https://id.example.com/end",
      { client_id: "client-1", post_logout_redirect_uri: `${ORIGIN}/` },
    ]);
    expect(browser.cookies.has("__Host-session")).toBe(false);
    // The cookie kept by somebody opens nothing any more.
    browser.cookies.set("__Host-session", cookie);
    expect(await browser.session()).toBeUndefined();
    expect(world.events.at(-1)).toEqual({ type: "signed-out", userId: "alice" });
  });

  test("ends it here also while the issuer is away", async () => {
    const world = setup();
    const browser = new Browser(world);
    await browser.signIn();
    world.later(61 * MINUTE);
    await browser.signIn();
    world.later(59 * MINUTE);
    world.issuer.intercept = () => new Response(null, { status: 503 });
    world.later(MINUTE - 1);
    expect(await next(await signOut(browser))).toContain("https://id.example.com/end");
    await world.database.exec("TRUNCATE auth_sessions");
    world.later(1);
    expect(await next(await signOut(browser))).toBe(`${ORIGIN}/`);
    expect(world.events.at(-1)).toEqual({ type: "issuer-sign-out-failed", reason: "discovery" });
  });

  test("at a host we do not know it refuses, though page and host agree", async () => {
    const stranger = new Browser(setup(), "https://evil.example.net");
    const response = await stranger.open("/auth/logout", { method: "POST", headers: { origin: "https://evil.example.net" } });
    expect([response.status, response.headers.get("clear-site-data")]).toEqual([403, null]);
  });

  test("called for a plain link it refuses, since any page can hold one", async () => {
    const world = setup();
    const browser = new Browser(world);
    await browser.signIn();
    const response = await world.auth.signOut(browser.request("/leave"));
    // Else a foreign page could empty the browser's cache of this app.
    expect([response.status, response.headers.get("clear-site-data")]).toEqual([403, null]);
    expect(await browser.session()).toBeDefined();
  });

  test("an issuer without such an address: back to the app", async () => {
    const world = setup();
    world.issuer.intercept = (url) =>
      url.pathname.startsWith("/.well-known")
        ? Response.json({ issuer: "https://id.example.com", authorization_endpoint: "https://id.example.com/authorize", token_endpoint: "https://id.example.com/token", jwks_uri: "https://id.example.com/keys" })
        : undefined;
    const browser = new Browser(world);
    await browser.signIn(alice);
    expect(await next(await signOut(browser))).toBe(`${ORIGIN}/`);
  });
});

test("the three addresses and their methods; any other path is the app's", async () => {
  const world = setup();
  const browser = new Browser(world);
  for (const [method, path, allow] of [
    ["POST", "/auth/login", "GET"],
    ["POST", "/auth/callback", "GET"],
    ["GET", "/auth/logout", "POST"],
  ] as const) {
    const response = await browser.open(path, { method });
    expect([path, response.status, response.headers.get("allow")]).toEqual([path, 405, allow]);
  }
  for (const path of ["/", "/auth", "/auth/login/", "/auth/other"]) expect(await world.auth.handle(browser.request(path))).toBeUndefined();
});
