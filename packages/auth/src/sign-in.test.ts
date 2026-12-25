import { describe, expect, test } from "bun:test";
import { createHmac, createPublicKey, generateKeyPairSync } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { publicKeys } from "./jwt.ts";
import { page } from "./http.ts";
import { alice, Browser, failure, HOST, member, MINUTE, ORIGIN, prepare, setup } from "./test-setup.ts";
import type { FakeToken } from "./testing/index.ts";

prepare();

/** The callback refuses, nobody is signed in, and the log says why. */
async function refused(world: ReturnType<typeof setup>, browser: Browser, address: string, reason: string, status = 400) {
  const response = await browser.open(address);
  expect(response.status).toBe(status);
  expect(world.reasons().at(-1)).toBe(reason);
  expect(browser.cookies.has("__Host-session")).toBe(false);
  expect(await world.count("auth_sessions")).toBe(0);
  return response;
}

const change = (address: string, params: Record<string, string | undefined>) => {
  const url = new URL(address);
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
  }
  return url.href;
};

describe("an answer that is not this browser's", () => {
  test("a foreign state: made up, missing, malformed, given twice", async () => {
    const world = setup();
    const browser = new Browser(world);
    const back = world.issuer.signIn(await browser.start(), alice);
    await refused(world, browser, change(back, { state: "A".repeat(43) }), "state");
    await refused(world, browser, change(back, { state: undefined }), "state");
    await refused(world, browser, change(back, { state: "short" }), "state");
    await refused(world, browser, `${back}&state=${"A".repeat(43)}`, "state");
    expect(world.issuer.calls).not.toContain("POST /token");
    // None of them spent the real one.
    expect((await browser.open(back)).status).toBe(303);
  });

  test("a sign-in somebody else began, slipped to this browser", async () => {
    const world = setup();
    const [attacker, victim] = [new Browser(world), new Browser(world)];
    const back = world.issuer.signIn(await attacker.start(), member("mallory"));
    await refused(world, victim, back, "browser");
    await victim.start();
    // Spent by the attempt, for the attacker's own browser too.
    await refused(world, attacker, back, "state");
    const again = world.issuer.signIn(await attacker.start(), member("mallory"));
    await refused(world, victim, again, "browser");
    expect(world.issuer.calls).not.toContain("POST /token");
  });

  test("a sign-in begun on another host of the app", async () => {
    const world = setup();
    const browser = new Browser(world);
    const back = world.issuer.signIn(await browser.start(), alice);
    await refused(world, browser, back.replace(HOST, "www.example.com"), "browser");
  });

  test("a sign-in left lying for ten minutes", async () => {
    const world = setup();
    const browser = new Browser(world);
    const back = world.issuer.signIn(await browser.start(), alice);
    world.later(10 * MINUTE);
    await refused(world, browser, back, "state");
  });

  test("another issuer in the answer (RFC 9207)", async () => {
    const world = setup();
    const browser = new Browser(world);
    await refused(world, browser, change(world.issuer.signIn(await browser.start(), alice), { iss: "https://evil.example.net" }), "issuer");
    expect(world.issuer.calls).not.toContain("POST /token");
    const twice = change(world.issuer.signIn(await browser.start(), alice), { iss: world.issuer.issuer });
    await refused(world, browser, `${twice}&iss=https://evil.example.net`, "issuer");
    const good = change(world.issuer.signIn(await browser.start(), alice), { iss: world.issuer.issuer });
    expect((await browser.open(good)).status).toBe(303);
  });
});

describe("a code", () => {
  test("a used address, opened again", async () => {
    const world = setup();
    const browser = new Browser(world);
    const back = world.issuer.signIn(await browser.start(), alice);
    expect((await browser.open(back)).status).toBe(303);
    const calls = world.issuer.calls.length;
    expect((await browser.open(back)).status).toBe(400);
    expect(world.reasons()).toEqual(["state"]);
    expect(world.issuer.calls).toHaveLength(calls);
    // The session it opened goes on.
    expect((await browser.session())?.user.id).toBe("alice");
  });

  test("two answers at once with one state: one gets in", async () => {
    const world = setup();
    const browser = new Browser(world);
    const back = world.issuer.signIn(await browser.start(), alice);
    const statuses = (await Promise.all([browser.open(back), browser.open(back)])).map(({ status }) => status);
    expect(statuses.toSorted()).toEqual([303, 400]);
    expect(await world.count("auth_sessions")).toBe(1);
  });

  test("a used code under a fresh state", async () => {
    const world = setup();
    const browser = new Browser(world);
    const used = new URL(world.issuer.signIn(await browser.start(), alice));
    const other = new Browser(world);
    const theirs = new URL(world.issuer.signIn(await other.start(), member("bob")));
    expect((await other.open(theirs.href)).status).toBe(303);
    const answer = await browser.open(change(used.href, { code: theirs.searchParams.get("code") ?? "" }));
    expect([answer.status, world.reasons().at(-1)]).toEqual([400, "code"]);
    expect(await browser.session()).toBeUndefined();
  });

  test("a code stolen from another browser fails at PKCE", async () => {
    const world = setup();
    const [thief, victim] = [new Browser(world), new Browser(world)];
    const stolen = new URL(world.issuer.signIn(await victim.start(), alice)).searchParams.get("code") ?? "";
    const own = world.issuer.signIn(await thief.start(), member("mallory"));
    await refused(world, thief, change(own, { code: stolen }), "code");
  });

  test("none, an empty one, two, an endless one", async () => {
    const world = setup();
    const browser = new Browser(world);
    const fresh = async () => world.issuer.signIn(await browser.start(), alice);
    await refused(world, browser, change(await fresh(), { code: undefined }), "code");
    await refused(world, browser, change(await fresh(), { code: "" }), "code");
    await refused(world, browser, `${await fresh()}&code=other`, "code");
    await refused(world, browser, change(await fresh(), { code: "x".repeat(2049) }), "code");
    expect(world.issuer.calls).not.toContain("POST /token");
  });

  test("the issuer refused, or the user turned back", async () => {
    const world = setup();
    const browser = new Browser(world);
    const response = await refused(world, browser, world.issuer.refuse(await browser.start(), "<script>"), "refused-by-issuer");
    expect(await response.text()).not.toContain("<script>");
    expect(await world.count("auth_sign_ins")).toBe(0);
  });
});

describe("an ID token that is not for this sign-in", () => {
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const cases: Record<string, [reason: string, tamper: (token: FakeToken) => void]> = {
    "another issuer": ["issuer", ({ claims }) => (claims["iss"] = "https://evil.example.net")],
    "the issuer with a slash": ["issuer", ({ claims }) => (claims["iss"] = "https://id.example.com/")],
    "another client's": ["audience", ({ claims }) => (claims["aud"] = ["client-2"])],
    "no audience": ["audience", ({ claims }) => delete claims["aud"]],
    "an audience that only begins like ours": ["audience", ({ claims }) => (claims["aud"] = "client-10")],
    "asked for by another client, for us too": ["authorized-party", ({ claims }) => Object.assign(claims, { aud: ["client-2", "client-1"], azp: "client-2" })],
    "for us alone, but asked for by another client": ["authorized-party", ({ claims }) => (claims["azp"] = "client-2")],
    "two audiences and nobody named": ["authorized-party", ({ claims }) => Object.assign(claims, { aud: ["client-2", "client-1"], azp: undefined })],
    "another nonce": ["nonce", ({ claims }) => (claims["nonce"] = "B".repeat(43))],
    "no nonce": ["nonce", ({ claims }) => delete claims["nonce"]],
    "run out": ["expired", ({ claims }) => (claims["exp"] = (claims["iat"] as number) - 60)],
    "no end": ["expired", ({ claims }) => delete claims["exp"]],
    "an end that is no number": ["expired", ({ claims }) => (claims["exp"] = "9999999999")],
    "from the future": ["issued-at", ({ claims }) => (claims["iat"] = (claims["iat"] as number) + 61)],
    "nobody": ["subject", ({ claims }) => delete claims["sub"]],
    "a subject without end": ["subject", ({ claims }) => (claims["sub"] = "x".repeat(256))],
    "a subject with half a character": ["subject", ({ claims }) => (claims["sub"] = "ali\ud83dce")],
    "a subject no database takes": ["subject", ({ claims }) => (claims["sub"] = "ali\u0000ce")],
    "larger than any token": ["token-malformed", ({ claims }) => (claims["more"] = "x".repeat(16 * 1024))],
    "a part too many": ["token-malformed", (token) => (token.sign = () => "c2ln.c2ln")],
    "alg none, unsigned": ["token-malformed", (token) => ((token.header["alg"] = "none"), (token.key = null))],
    "alg none, with a signature": ["token-algorithm", ({ header }) => (header["alg"] = "none")],
    "another algorithm": ["token-algorithm", ({ header }) => (header["alg"] = "HS256")],
    "an extension we do not know": ["token-algorithm", ({ header }) => Object.assign(header, { crit: ["b64"], b64: false })],
    "signed with the issuer's public key as a password": [
      "token-algorithm",
      (token) => {
        const password = token.key === null ? "" : createPublicKey(token.key).export({ type: "spki", format: "pem" });
        token.header["alg"] = "HS256";
        token.sign = (body) => createHmac("sha256", password).update(body).digest("base64url");
      },
    ],
    "a foreign key under a known name": ["token-signature", (token) => (token.key = other.privateKey)],
    "a key nobody published": ["token-key", (token) => ((token.header["kid"] = "made-up"), (token.key = other.privateKey))],
    "a key that comes along with it": [
      "token-key",
      (token) => ((token.header = { alg: "RS256", jwk: other.publicKey.export({ format: "jwk" }) }), (token.key = other.privateKey)),
    ],
    "a user of another organisation": ["organisation", ({ claims }) => Object.assign(claims, member("alice", ["member"], "org-2").claims)],
    "a user of another organisation with a role in ours": ["organisation", ({ claims }) => (claims["urn:zitadel:iam:user:resourceowner:id"] = "org-2")],
    "no organisation": ["organisation", ({ claims }) => delete claims["urn:zitadel:iam:user:resourceowner:id"]],
    "roles in another project only": [
      "no-role",
      ({ claims }) => {
        delete claims["urn:zitadel:iam:org:project:project-1:roles"];
        Object.assign(claims, member("alice", ["owner"], "org-1", "project-2").claims);
      },
    ],
    "a role another organisation granted": ["no-role", ({ claims }) => (claims["urn:zitadel:iam:org:project:project-1:roles"] = { owner: { "org-2": "x" } })],
    "no role at all": ["no-role", ({ claims }) => (claims["urn:zitadel:iam:org:project:project-1:roles"] = {})],
  };
  for (const [name, [reason, tamper]] of Object.entries(cases)) {
    test(name, async () => {
      const world = setup();
      const browser = new Browser(world);
      world.issuer.tamper = tamper;
      const status = reason === "organisation" || reason === "no-role" ? 403 : 400;
      await refused(world, browser, world.issuer.signIn(await browser.start(), alice), reason, status);
    });
  }

  test("a key the issuer took back is worth nothing after ten minutes", async () => {
    const world = setup();
    const browser = new Browser(world);
    expect((await browser.signIn()).status).toBe(303);
    const old = world.issuer.rotate();
    world.issuer.tamper = (token) => {
      token.header["kid"] = old?.kid;
      token.key = old?.key ?? null;
    };
    world.later(10 * MINUTE);
    const other = new Browser(world);
    expect((await other.signIn(member("bob"))).status).toBe(400);
    expect(world.reasons()).toEqual(["token-key"]);
  });

  test("a new key of the issuer is fetched, for an unknown one at most once a minute", async () => {
    const world = setup();
    const browser = new Browser(world);
    const fetched = () => world.issuer.calls.filter((call) => call === "GET /keys").length;
    await browser.signIn();
    world.issuer.rotate();
    world.later(MINUTE);
    expect((await browser.signIn()).status).toBe(303);
    expect(fetched()).toBe(2);
    world.issuer.tamper = ({ header }) => (header["kid"] = "made-up");
    for (let i = 0; i < 5; i += 1) expect((await browser.signIn()).status).toBe(400);
    expect(fetched()).toBe(2);
  });

  test("up to a minute between the clocks is fine", async () => {
    const world = setup();
    world.issuer.tamper = ({ claims }) => Object.assign(claims, { iat: (claims["iat"] as number) + 59, exp: (claims["iat"] as number) - 59 });
    expect((await new Browser(world).signIn()).status).toBe(303);
  });
});

test("a name has no control characters and no halves, at most 200 characters, and is never empty", async () => {
  const world = setup();
  const browser = new Browser(world);
  for (const [given, shown] of [
    ["Al\u0000i\u001bce\ud83d", "Alice"],
    ["\u0000", "alice"],
    ["x".repeat(201), "x".repeat(200)],
    ["\u{1f600}".repeat(201), "\u{1f600}".repeat(200)],
  ] as const) {
    await browser.signIn({ ...alice, name: given });
    expect((await browser.session())?.user.name).toBe(shown);
  }
});

test("a role the database refuses is left out, and with no other the sign-in is refused", async () => {
  const world = setup();
  const browser = new Browser(world);
  await browser.signIn(member("alice", ["mem\u0000ber", "own\ud83der", "member"]));
  expect((await browser.session())?.roles).toEqual(["member"]);
  for (const role of ["\u0000", "own\ud83der"]) expect((await new Browser(world).signIn(member("bob", [role]))).status).toBe(403);
  expect(world.reasons()).toEqual(["no-role", "no-role"]);
});

describe("two tabs", () => {
  test("both begin, both get in, whichever comes first", async () => {
    const world = setup();
    const browser = new Browser(world);
    const first = await browser.start("/auth/login?return_to=/one");
    const second = await browser.start("/auth/login?return_to=/two");
    const later = await browser.open(world.issuer.signIn(second, alice));
    expect(later.headers.get("location")).toBe(`${ORIGIN}/two`);
    const session = browser.cookies.get("__Host-session");
    const earlier = await browser.open(world.issuer.signIn(first, alice));
    expect(earlier.headers.get("location")).toBe(`${ORIGIN}/one`);
    expect(browser.cookies.get("__Host-session")).not.toBe(session);
    // One browser, one session: the second one replaced the first.
    expect(await world.count("auth_sessions")).toBe(1);
    expect((await browser.session())?.user.id).toBe("alice");
  });

  test("the state of one tab does not go with the code of the other", async () => {
    const world = setup();
    const browser = new Browser(world);
    const [first, second] = [new URL(world.issuer.signIn(await browser.start(), alice)), new URL(world.issuer.signIn(await browser.start(), alice))];
    await refused(world, browser, change(first.href, { code: second.searchParams.get("code") ?? "" }), "code");
  });
});

describe("a sign-in that works", () => {
  test("asks for exactly what the flow needs", async () => {
    const world = setup();
    const url = new URL(await new Browser(world).start());
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "client-1",
      response_type: "code",
      scope: "openid profile urn:zitadel:iam:org:id:org-1 urn:zitadel:iam:org:project:id:project-1:aud urn:zitadel:iam:org:projects:roles urn:zitadel:iam:user:resourceowner",
      redirect_uri: `${ORIGIN}/auth/callback`,
      state: expect.stringMatching(/^[\w-]{43}$/),
      nonce: expect.stringMatching(/^[\w-]{43}$/),
      code_challenge: expect.stringMatching(/^[\w-]{43}$/),
      code_challenge_method: "S256",
    });
  });

  test("gives a session, and a cookie no script and no neighbour can touch", async () => {
    const world = setup();
    const browser = new Browser(world);
    const response = await browser.signIn(member("alice", ["owner", "member"]), "/auth/login?return_to=%2Fitems%3Fpage%3D2");
    expect(response.headers.get("location")).toBe(`${ORIGIN}/items?page=2`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.getSetCookie()).toEqual([expect.stringMatching(/^__Host-session=[\w-]{43}; Path=\/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax$/)]);
    expect(await browser.session()).toEqual({
      user: { id: "alice", name: "Name of alice" },
      organisation: "org-1",
      roles: ["owner", "member"],
      how: "cookie",
      signedInAt: new Date(world.now()),
    });
    expect(world.events).toEqual([{ type: "signed-in", userId: "alice" }]);
  });

  test("nothing the browser holds stands in the database", async () => {
    const world = setup();
    const browser = new Browser(world);
    const url = new URL(await browser.start());
    const waiting = JSON.stringify((await world.database.query("SELECT * FROM auth_sign_ins")).rows);
    for (const secret of [url.searchParams.get("state"), url.searchParams.get("nonce"), browser.cookies.get("__Host-sign-in")]) {
      expect(secret).toBeTruthy();
      expect(waiting).not.toContain(secret ?? "");
    }
    await browser.signIn();
    const open = JSON.stringify((await world.database.query("SELECT * FROM auth_sessions")).rows);
    expect(open).not.toContain(browser.cookies.get("__Host-session") ?? "");
  });

  test("a session planted before the sign-in is not the one after it", async () => {
    const world = setup();
    const browser = new Browser(world);
    const planted = "P".repeat(43);
    browser.cookies.set("__Host-session", planted);
    await browser.signIn();
    expect(browser.cookies.get("__Host-session")).not.toBe(planted);
    browser.cookies.set("__Host-session", planted);
    expect(await browser.session()).toBeUndefined();
  });

  test("goes back only to a path of the app", async () => {
    const world = setup();
    for (const [asked, given] of [
      ["/items#top", "/items#top"],
      ["//evil.example.net", "/"],
      ["//evil.example.net/items", "/"],
      ["/\\evil.example.net", "/"],
      ["/\t/evil.example.net", "/"],
      ["/.//evil.example.net", "/"],
      ["https://evil.example.net/", "/"],
      ["items", "/"],
      ["/auth/logout", "/"],
      [`/${"x".repeat(2048)}`, "/"],
    ] as const) {
      const response = await new Browser(world).signIn(alice, `/auth/login?return_to=${encodeURIComponent(asked)}`);
      expect([asked, response.headers.get("location")]).toEqual([asked, ORIGIN + given]);
    }
  });

  test("without members in the configuration every user of the issuer comes in, without roles", async () => {
    const world = setup({ members: undefined } as never);
    const browser = new Browser(world);
    expect(new URL(await browser.start()).searchParams.get("scope")).toBe("openid profile");
    await browser.signIn({ sub: "carol" });
    expect(await browser.session()).toEqual({ user: { id: "carol", name: "carol" }, roles: [], how: "cookie", signedInAt: new Date(world.now()) });
  });

  test("somebody without access can come back with another account", async () => {
    const world = setup();
    const browser = new Browser(world);
    const response = await browser.signIn(member("eve", []));
    expect(await response.text()).toContain('href="/auth/login?account=other"');
    expect(new URL(await browser.start("/auth/login?account=other")).searchParams.get("prompt")).toBe("select_account");
  });
});

describe("hosts", () => {
  test("a Host header we do not know starts nothing and finishes nothing", async () => {
    const world = setup();
    const stranger = new Browser(world, "https://evil.example.net");
    const response = await stranger.open("/auth/login");
    expect([response.status, response.headers.get("location"), world.reasons()]).toEqual([400, null, ["host"]]);
    expect((await stranger.open(`/auth/callback?state=${"A".repeat(43)}&code=x`)).status).toBe(400);
    expect(world.issuer.calls).toEqual([]);
  });

  test("each configured host has a return address of its own", async () => {
    const world = setup();
    const browser = new Browser(world, "https://www.example.com");
    const response = await browser.signIn();
    expect(response.headers.get("location")).toBe("https://www.example.com/");
  });
});

describe("the client's key", () => {
  test("a new key in the file is used at the next sign-in, without a restart", async () => {
    const world = setup();
    const next = world.issuer.newClientKey();
    writeFileSync(world.keyFile, next);
    world.issuer.forgetClientKeys();
    expect((await new Browser(world).signIn()).status).toBe(503);
    writeFileSync(world.keyFile, world.issuer.newClientKey());
    expect((await new Browser(world).signIn()).status).toBe(303);
  });

  test("a key the issuer no longer knows: not possible at the moment, and no word of the key", async () => {
    const world = setup();
    world.issuer.forgetClientKeys();
    const response = await new Browser(world).signIn();
    expect([response.status, world.reasons()]).toEqual([503, ["token-answer"]]);
  });

  test("a file that is half written or gone leaves the last good key in use", async () => {
    const world = setup();
    writeFileSync(world.keyFile, '{"keyId": "k", "key": "-----BEGIN RSA PRIV');
    expect((await new Browser(world).signIn()).status).toBe(303);
    rmSync(world.keyFile);
    expect((await new Browser(world).signIn(member("bob"))).status).toBe(303);
    const told = world.events.filter(({ type }) => type === "key-file-unusable");
    expect(told).toEqual([
      { type: "key-file-unusable", reason: "the client's key file needs keyId and key" },
      { type: "key-file-unusable", reason: "the client's key file cannot be read" },
    ]);
  });
});

describe("an issuer in trouble", () => {
  const troubles: Record<string, [reason: string, path: string, answer: () => Response]> = {
    "does not describe itself": ["discovery", "/.well-known/openid-configuration", () => new Response("no", { status: 500 })],
    "describes another": ["discovery-issuer", "/.well-known/openid-configuration", () => Response.json({ issuer: "https://evil.example.net" })],
    "sends the browser over plain http": [
      "discovery-endpoint",
      "/.well-known/openid-configuration",
      () =>
        Response.json({
          issuer: "https://id.example.com",
          authorization_endpoint: "http://id.example.com/authorize",
          token_endpoint: "https://id.example.com/token",
          jwks_uri: "https://id.example.com/keys",
        }),
    ],
    "answers without an end": ["network", "/.well-known/openid-configuration", () => new Response("x".repeat(256 * 1024 + 1))],
  };
  for (const [name, [reason, path, answer]] of Object.entries(troubles)) {
    test(name, async () => {
      const world = setup();
      world.issuer.intercept = (url) => (url.pathname === path ? answer() : undefined);
      const response = await new Browser(world).open("/auth/login?return_to=/items");
      expect([response.status, world.reasons()]).toEqual([503, [reason]]);
      expect(await response.text()).toContain('href="/auth/login?return_to=/items"');
      expect(await world.count("auth_sign_ins")).toBe(0);
      world.issuer.intercept = undefined;
      expect((await new Browser(world).signIn()).status).toBe(303);
    });
  }

  test("an ID token in an answer that is an error is not read", async () => {
    const world = setup();
    const { auth } = setup({ keyFile: world.keyFile }, {
      now: world.now,
      onEvent: (event) => world.events.push(event),
      fetch: async (url, init) => {
        const response = await world.issuer.fetch(url, init);
        return url.endsWith("/token") ? new Response(response.body, { status: 500 }) : response;
      },
    });
    const response = await new Browser({ ...world, auth }).signIn();
    expect([response.status, world.reasons()]).toEqual([503, ["token-answer"]]);
  });

  test("every request to it ends by itself and follows no redirect", async () => {
    const world = setup();
    const asked: RequestInit[] = [];
    const fetch = (url: string, init: RequestInit) => {
      asked.push(init);
      return world.issuer.fetch(url, init);
    };
    const { auth } = setup({ keyFile: world.keyFile }, { now: world.now, fetch });
    await new Browser({ ...world, auth }).signIn();
    expect(asked.map(({ signal, redirect }) => [signal instanceof AbortSignal, redirect])).toEqual([[true, "error"], [true, "error"], [true, "error"]]);
  });

  test("no answer to the code, or no keys: nobody gets in, and the next try works", async () => {
    const world = setup();
    for (const path of ["/token", "/keys"]) {
      world.issuer.intercept = (url) => (url.pathname === path ? new Response("<h1>busy</h1>", { status: 502 }) : undefined);
      const response = await new Browser(world).signIn();
      expect([path, response.status]).toEqual([path, 503]);
      expect(await response.text()).not.toContain("busy");
    }
    world.issuer.intercept = undefined;
    expect((await new Browser(world).signIn()).status).toBe(303);
    expect(world.reasons()).toEqual(["token-answer", "keys"]);
  });
});

test("the app can show a page of its own when a sign-in fails; no cache and no next page learns its address", async () => {
  const world = setup({}, { failurePage: ({ status, reason, retry }) => Response.json({ status, reason, retry }, { status, headers: { "cache-control": "public" } }) });
  const response = await new Browser(world).open("/auth/callback?code=x");
  expect([response.headers.get("cache-control"), response.headers.get("referrer-policy")]).toEqual(["no-store", "no-referrer"]);
  expect([response.status, await response.json()]).toEqual([400, { status: 400, reason: "state", retry: "/auth/login" }]);
});

test("the app's page keeps the type it has, and a redirect stays one", async () => {
  const answer = async (shown: Response) => new Browser(setup({}, { failurePage: () => shown })).open("/auth/callback");
  // The type a text has by itself shows only once the server sends it.
  using server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => answer(new Response("no", { status: 400 })) });
  const sent = await fetch(server.url);
  expect([sent.status, sent.headers.get("cache-control"), sent.headers.get("content-type")]).toEqual([400, "no-store", expect.stringMatching(/^text\/plain/)]);
  const moved = await answer(Response.redirect(`${ORIGIN}/failed`, 303));
  expect([moved.status, moved.headers.get("location"), moved.headers.get("cache-control")]).toEqual([303, `${ORIGIN}/failed`, "no-store"]);
});

test("a database that fails is the app's to answer, not a failed sign-in", async () => {
  const down = new Error("connection refused");
  const world = setup({}, { sql: { query: () => Promise.reject(down), transaction: () => Promise.reject(down) } });
  for (const path of ["/auth/login", `/auth/callback?state=${"A".repeat(43)}`]) expect(await failure(new Browser(world).open(path))).toBe(down);
  expect(world.events).toEqual([]);
});

test("a page escapes what it shows, may load nothing, and is kept by no cache", async () => {
  const response = page(200, "<b>'&", { href: '"><script>', text: "<i>", atOnce: true });
  const html = await response.text();
  expect(html).toContain("&lt;b&gt;&#39;&amp;");
  expect(html).not.toMatch(/<b>|<script>|<i>/);
  expect(response.headers.get("content-security-policy")).toStartWith("default-src 'none'");
  expect([response.headers.get("cache-control"), response.headers.get("referrer-policy")]).toEqual(["no-store", "no-referrer"]);
});

test("the way to the issuer and back passes no address on", async () => {
  const world = setup();
  const browser = new Browser(world);
  const login = await browser.open("/auth/login");
  const back = await browser.open(world.issuer.signIn(login.headers.get("location") ?? "", alice));
  for (const response of [login, back]) expect([response.headers.get("cache-control"), response.headers.get("referrer-policy")]).toEqual(["no-store", "no-referrer"]);
});

test("of the issuer's keys only strong RSA ones for RS256 signatures count", () => {
  const jwk = (bits: number, more: object = {}) => ({ ...generateKeyPairSync("rsa", { modulusLength: bits }).publicKey.export({ format: "jwk" }), kid: "k", ...more });
  const count = (key: unknown) => publicKeys([key]).size;
  expect([count(jwk(2048)), count(jwk(2048, { use: "sig", alg: "RS256" }))]).toEqual([1, 1]);
  expect([count(jwk(1024)), count(jwk(2048, { use: "enc" })), count(jwk(2048, { alg: "RS512" })), count(jwk(2048, { kid: "" })), count("key")]).toEqual([0, 0, 0, 0, 0]);
});
