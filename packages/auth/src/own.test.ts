import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { START_MS } from "../../../templates/bun-app/src/kit/testing.ts";
import { createOwnAuth } from "./own.ts";

const HOST = "shop.example.com";
const ORIGIN = `https://${HOST}`;
const MINUTE = 60_000;

const db = new PGlite();
const m1 = Bun.file(new URL("../migrations/0001_auth.sql", import.meta.url)).text();
const m2 = Bun.file(new URL("../migrations/0002_own_users.sql", import.meta.url)).text();

beforeAll(async () => {
  await db.exec(await m1);
  await db.exec(await m2);
}, START_MS);

beforeEach(async () => {
  await db.exec("TRUNCATE auth_tokens, auth_users, auth_sessions, auth_sign_ins");
});

function cookiePair(setCookieHeader: string): string {
  return setCookieHeader.split(";")[0] ?? "";
}

describe("createOwnAuth (portable Postgres end-user auth)", () => {
  test("registers with Argon2id hash, authenticates, creates __Host-session and enforces strict Origin on POST", async () => {
    let time = Date.UTC(2026, 11, 26, 12, 0, 0);
    const auth = createOwnAuth({
      config: { hosts: [HOST] },
      sql: db,
      now: () => time,
    });

    const reg = await auth.register({
      email: "  Alice@Example.com ",
      password: "correct horse battery staple",
      name: "Alice",
    });
    expect(reg.ok).toBe(true);
    if (!reg.ok) return;
    expect(reg.user.email).toBe("alice@example.com");
    expect(reg.user.roles).toEqual(["user"]);
    expect(reg.user.emailVerified).toBe(false);

    // Duplicate email (case-insensitive) is refused cleanly.
    const dup = await auth.register({
      email: "ALICE@example.com",
      password: "another strong password",
      name: "Alice 2",
    });
    expect(dup).toEqual({ ok: false, reason: "email_taken" });

    // Weak password refused.
    const weak = await auth.register({
      email: "bob@example.com",
      password: "short",
      name: "Bob",
    });
    expect(weak).toEqual({ ok: false, reason: "weak_password" });

    // Stored hash is Argon2id, never plaintext.
    const stored = await db.query<{ password_hash: string }>("SELECT password_hash FROM auth_users WHERE id = $1", [reg.user.id]);
    expect(stored.rows[0]?.password_hash).toStartWith("$argon2id$");

    // Wrong password and unknown user both return undefined.
    expect(await auth.authenticate("alice@example.com", "wrong password value")).toBeUndefined();
    expect(await auth.authenticate("nobody@example.com", "correct horse battery staple")).toBeUndefined();

    // Valid password returns the user, once the email is verified.
    const verify = await auth.issueToken("alice@example.com", "verify");
    await auth.verifyEmail(verify?.token ?? "");
    const authed = await auth.authenticate("ALICE@EXAMPLE.COM", "correct horse battery staple");
    expect(authed?.id).toBe(reg.user.id);

    // Session cookie has __Host- prefix + Secure + HttpOnly + SameSite=Lax.
    const opened = await auth.createSession(reg.user);
    expect(opened.setCookie).toContain("__Host-session=");
    expect(opened.setCookie).toContain("HttpOnly");
    expect(opened.setCookie).toContain("Secure");
    const cookieHeader = cookiePair(opened.setCookie);

    // GET on configured host succeeds.
    const getSession = await auth.session(new Request(`${ORIGIN}/api/me`, { headers: { cookie: cookieHeader } }));
    expect(getSession?.user.id).toBe(reg.user.id);

    // POST from foreign Origin is refused (CSRF protection).
    const badPost = await auth.session(
      new Request(`${ORIGIN}/api/orders`, {
        method: "POST",
        headers: { cookie: cookieHeader, origin: "https://evil.example.com" },
      }),
    );
    expect(badPost).toBeUndefined();

    // POST from own Origin succeeds.
    const goodPost = await auth.session(
      new Request(`${ORIGIN}/api/orders`, {
        method: "POST",
        headers: { cookie: cookieHeader, origin: ORIGIN, "sec-fetch-site": "same-origin" },
      }),
    );
    expect(goodPost?.user.id).toBe(reg.user.id);

    // Idle expiry ends session.
    time += 61 * MINUTE;
    expect(await auth.session(new Request(`${ORIGIN}/api/me`, { headers: { cookie: cookieHeader } }))).toBeUndefined();
  });

  test("single-use reset token updates password, revokes all active sessions and cannot be replayed", async () => {
    let time = Date.UTC(2026, 11, 26, 12, 0, 0);
    const auth = createOwnAuth({
      config: { hosts: [HOST], tokenTtlMs: 15 * MINUTE },
      sql: db,
      now: () => time,
      // Fast deterministic hash for token/lifecycle tests.
      hashPassword: (p) => Promise.resolve(`hash:${p}`),
      verifyPassword: (p, h) => Promise.resolve(h === `hash:${p}`),
    });

    const reg = await auth.register({ email: "carol@example.com", password: "old-strong-password", name: "Carol" });
    if (!reg.ok) throw new Error("register failed");

    const s1 = await auth.createSession(reg.user);
    const s2 = await auth.createSession(reg.user);

    const issued = await auth.issueToken("carol@example.com", "reset");
    expect(issued).toBeDefined();
    if (!issued) return;

    // Raw token is NOT stored in DB (only SHA-256 hex digest).
    const rows = await db.query<{ token_digest: string }>("SELECT token_digest FROM auth_tokens");
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.token_digest).not.toBe(issued.token);
    expect(rows.rows[0]?.token_digest).toMatch(/^[0-9a-f]{64}$/);

    // Resetting password consumes token and invalidates both existing sessions.
    const reset = await auth.resetPassword(issued.token, "new-strong-password");
    expect(reset).toEqual({ ok: true, userId: reg.user.id });

    // Replaying the same reset token fails.
    expect(await auth.resetPassword(issued.token, "another-strong-password")).toEqual({ ok: false, reason: "invalid_token" });

    // Both old sessions are revoked.
    expect(await auth.session(new Request(`${ORIGIN}/me`, { headers: { cookie: cookiePair(s1.setCookie) } }))).toBeUndefined();
    expect(await auth.session(new Request(`${ORIGIN}/me`, { headers: { cookie: cookiePair(s2.setCookie) } }))).toBeUndefined();

    // Old password fails, new password works.
    expect(await auth.authenticate("carol@example.com", "old-strong-password")).toBeUndefined();
    expect((await auth.authenticate("carol@example.com", "new-strong-password"))?.id).toBe(reg.user.id);

    // Email verification + magic link + expiry.
    const verify = await auth.issueToken("carol@example.com", "verify");
    expect((await auth.verifyEmail(verify!.token))?.emailVerified).toBe(true);

    const magic = await auth.issueToken("carol@example.com", "magic");
    time += 16 * MINUTE;
    expect(await auth.consumeToken(magic!.token, "magic")).toBeUndefined();

    // Disabling user kills active sessions and blocks login.
    const s3 = await auth.createSession(reg.user);
    expect(await auth.disableUser(reg.user.id)).toBe(true);
    expect(await auth.session(new Request(`${ORIGIN}/me`, { headers: { cookie: cookiePair(s3.setCookie) } }))).toBeUndefined();
    expect(await auth.authenticate("carol@example.com", "new-strong-password")).toBeUndefined();
  });

  describe("with a fast hash", () => {
    const fast = {
      hashPassword: (p: string) => Promise.resolve(`hash:${p}`),
      verifyPassword: (p: string, h: string) => Promise.resolve(h === `hash:${p}`),
    };
    const auth = createOwnAuth({ config: { hosts: [HOST] }, sql: db, ...fast });
    const dora = async () => {
      const made = await auth.register({ email: "dora@example.com", password: "a-long-password", name: "Dora" });
      if (!made.ok) throw new Error(made.reason);
      return made.user;
    };

    test("a request's body gives nobody a role; the second argument does", async () => {
      const body = { email: "eve@example.com", password: "a-long-password", name: "Eve", roles: ["admin"] };
      expect(await auth.register(body)).toMatchObject({ ok: true, user: { roles: ["user"] } });
      expect(await auth.register({ ...body, email: "root@example.com" }, ["admin"])).toMatchObject({ ok: true, user: { roles: ["admin"] } });
    });

    test("control characters never reach the database", async () => {
      expect(await auth.register({ email: "a\0@example.com", password: "a-long-password", name: "A" })).toEqual({ ok: false, reason: "invalid_email" });
      expect(await auth.register({ email: "a@example.com", password: "a-long-password", name: "A\r\nBcc: b" })).toEqual({ ok: false, reason: "invalid_name" });
    });

    test("only a page of the app signs out, with a GET too", async () => {
      const { setCookie } = await auth.createSession(await dora());
      const headers = { cookie: cookiePair(setCookie) };
      const elsewhere = { ...headers, origin: "https://evil.example.com", "sec-fetch-site": "cross-site" };
      expect(await auth.signOut(new Request(`${ORIGIN}/out`, { headers }))).toEqual({ cleared: false });
      expect(await auth.signOut(new Request(`${ORIGIN}/out`, { method: "POST", headers: elsewhere }))).toEqual({ cleared: false });
      expect(await auth.session(new Request(`${ORIGIN}/me`, { headers }))).toBeDefined();
      const out = await auth.signOut(new Request(`${ORIGIN}/out`, { method: "POST", headers: { ...headers, origin: ORIGIN } }));
      expect(out.cleared).toBe(true);
      expect(out.setCookie).toContain("Max-Age=0");
      expect(await auth.session(new Request(`${ORIGIN}/me`, { headers }))).toBeUndefined();
    });

    test("a password lets nobody in before the email is verified, unless the app sends no mail", async () => {
      await dora();
      expect(await auth.authenticate("dora@example.com", "a-long-password")).toBeUndefined();
      const noMail = createOwnAuth({ config: { hosts: [HOST], sendsMail: false }, sql: db, ...fast });
      expect(await noMail.authenticate("dora@example.com", "a-long-password")).toMatchObject({ emailVerified: false });
      // Another person may have set the password: a sign-in by mail does not make it good.
      const magic = await auth.issueToken("dora@example.com", "magic");
      expect(await auth.consumeToken(magic?.token ?? "", "magic")).toMatchObject({ emailVerified: false });
      expect(await auth.authenticate("dora@example.com", "a-long-password")).toBeUndefined();
      const verify = await auth.issueToken("dora@example.com", "verify");
      await auth.verifyEmail(verify?.token ?? "");
      expect(await auth.authenticate("dora@example.com", "a-long-password")).toMatchObject({ emailVerified: true });
    });

    test("a reset by mail verifies the email, with the new password alone", async () => {
      await dora();
      const reset = await auth.issueToken("dora@example.com", "reset");
      await auth.resetPassword(reset?.token ?? "", "the-owners-password");
      expect(await auth.authenticate("dora@example.com", "a-long-password")).toBeUndefined();
      expect(await auth.authenticate("dora@example.com", "the-owners-password")).toMatchObject({ emailVerified: true });
    });

    test("a token works once, for its purpose, and a reset ends all the others", async () => {
      await dora();
      const token = async (purpose: "reset" | "magic" | "verify") => (await auth.issueToken("dora@example.com", purpose))?.token ?? "";
      const magic = await token("magic");
      expect(await auth.resetPassword(magic, "another-password")).toEqual({ ok: false, reason: "invalid_token" });
      expect(await auth.verifyEmail(magic)).toBeUndefined();
      expect(await auth.consumeToken(magic, "reset")).toBeUndefined();
      const twice = await Promise.all([auth.consumeToken(magic, "magic"), auth.consumeToken(magic, "magic")]);
      expect(twice.filter((user) => user !== undefined)).toHaveLength(1);
      const [reset, secondReset, secondMagic] = [await token("reset"), await token("reset"), await token("magic")];
      expect(await auth.resetPassword(reset, "another-password")).toMatchObject({ ok: true });
      expect(await auth.resetPassword(secondReset, "a-third-password")).toMatchObject({ ok: false });
      expect(await auth.consumeToken(secondMagic, "magic")).toBeUndefined();
    });

    test("a reset token that is too old changes nothing", async () => {
      let time = Date.UTC(2026, 11, 26);
      const timed = createOwnAuth({ config: { hosts: [HOST], sendsMail: false }, sql: db, now: () => time, ...fast });
      await dora();
      const issued = await timed.issueToken("dora@example.com", "reset");
      time += 15 * MINUTE;
      expect(await timed.resetPassword(issued?.token ?? "", "another-password")).toEqual({ ok: false, reason: "invalid_token" });
      expect(await timed.authenticate("dora@example.com", "a-long-password")).toBeDefined();
    });

    test("a session opened while the account was being disabled is worth nothing", async () => {
      const user = await dora();
      await auth.disableUser(user.id);
      const headers = { cookie: cookiePair((await auth.createSession(user)).setCookie) };
      expect(await auth.session(new Request(`${ORIGIN}/me`, { headers }))).toBeUndefined();
    });

    test("a new sign-in ends the browser's old session", async () => {
      const user = await dora();
      const headers = { cookie: cookiePair((await auth.createSession(user)).setCookie) };
      await auth.createSession(user, new Request(`${ORIGIN}/in`, { method: "POST", headers }));
      expect(await auth.session(new Request(`${ORIGIN}/me`, { headers }))).toBeUndefined();
    });

    test("an unknown email costs one check as a known one does, and two hashes run at once at most", async () => {
      let [running, most, checks] = [0, 0, 0];
      const slowly = async <T>(value: T) => {
        most = Math.max(most, (running += 1));
        await Bun.sleep(2);
        running -= 1;
        return value;
      };
      const counted = createOwnAuth({
        config: { hosts: [HOST] },
        sql: db,
        hashPassword: (p) => slowly(`hash:${p}`),
        verifyPassword: (p, h) => ((checks += 1), slowly(h === `hash:${p}`)),
      });
      await dora();
      for (const email of ["dora@example.com", "nobody@example.com", "no address"]) {
        checks = 0;
        expect(await counted.authenticate(email, "wrong-password")).toBeUndefined();
        expect(checks).toBe(1);
      }
      await Promise.all(Array.from({ length: 10 }, () => counted.authenticate("nobody@example.com", "wrong-password")));
      expect(most).toBe(2);
    });
  });
});
