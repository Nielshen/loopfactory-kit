import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeMailer, createScalewayTemMailer, type MailError, type MailFetch, mailerFromEnv, validateMessage } from "./index.ts";

const PROJECT_ID = "11111111-2222-3333-4444-555555555555";
const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("validateMessage & createFakeMailer", () => {
  test("blocks CR/LF header injection in email, display name and subject", () => {
    expect(() =>
      validateMessage({
        to: "victim@example.com\r\nBcc: attacker@evil.example",
        subject: "Hello",
        text: "Body",
      }),
    ).toThrow("invalid email address");

    expect(() =>
      validateMessage({
        to: { email: "alice@example.com", name: "Alice\nX-Injected: 1" },
        subject: "Hello",
        text: "Body",
      }),
    ).toThrow("invalid email display name");

    expect(() =>
      validateMessage({
        to: "alice@example.com",
        subject: "Reset\r\nBcc: evil@example.com",
        text: "Body",
      }),
    ).toThrow("invalid email subject");
  });

  test("records normalized messages offline via createFakeMailer", async () => {
    const fake = createFakeMailer();
    const res = await fake.send({
      to: ["alice@example.com", { email: "bob@example.com", name: "Bob" }],
      subject: "Welcome",
      text: "Hello!",
    });
    expect(res).toEqual({ id: "fake-1", provider: "fake" });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.to).toEqual([
      { email: "alice@example.com" },
      { email: "bob@example.com", name: "Bob" },
    ]);
    fake.clear();
    expect(fake.sent).toHaveLength(0);
  });
});

describe("createScalewayTemMailer (EU-native fr-par)", () => {
  test("sends to Scaleway Paris fr-par API using token from mounted file and supports live key rotation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lf-mail-"));
    tempDirs.push(dir);
    const keyFile = join(dir, "mail-api-key");
    writeFileSync(keyFile, "scw-secret-token-v1\n");

    const seen: { url: string; token: string | null; body: Record<string, unknown> }[] = [];
    const mailer = mailerFromEnv(
      {
        MAIL_FROM: "noreply@shop.example.eu",
        MAIL_PROJECT_ID: PROJECT_ID,
        APP_SECRETS_DIR: dir,
      },
      {
        fetch: (input, init) => {
          const headers = new Headers(init?.headers);
          seen.push({
            url: String(input),
            token: headers.get("x-auth-token"),
            body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          });
          return Promise.resolve(Response.json({ emails: [{ id: `scw-msg-${seen.length}` }] }));
        },
      },
    );

    const first = await mailer.send({
      to: "user@example.de",
      subject: "Passwort zurücksetzen",
      text: "Link: https://shop.example.eu/reset/abc",
      replyTo: { email: "support@shop.example.eu", name: "Support" },
    });
    expect(first).toEqual({ id: "scw-msg-1", provider: "scaleway-tem:fr-par" });
    expect(seen[0]?.url).toBe("https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/emails");
    expect(seen[0]?.token).toBe("scw-secret-token-v1");
    expect(seen[0]?.body.project_id).toBe(PROJECT_ID);
    expect(seen[0]?.body.additional_headers).toEqual([{ key: "Reply-To", value: '"Support" <support@shop.example.eu>' }]);

    // Rotating the secret file takes effect on the next send without restarting.
    writeFileSync(keyFile, "scw-secret-token-v2\n");
    await mailer.send({ to: "user@example.de", subject: "Code", text: "123456" });
    expect(seen[1]?.token).toBe("scw-secret-token-v2");

    // Empty or gone, as for a moment while it is replaced: the last key goes on.
    writeFileSync(keyFile, "");
    await mailer.send({ to: "user@example.de", subject: "Code", text: "123456" });
    rmSync(keyFile);
    await mailer.send({ to: "user@example.de", subject: "Code", text: "123456" });
    expect(seen.slice(2).map(({ token }) => token)).toEqual(["scw-secret-token-v2", "scw-secret-token-v2"]);
  });

  test("refuses non-HTTPS baseUrl, bad project UUID and hides token on upstream HTTP error", async () => {
    expect(() =>
      createScalewayTemMailer({
        projectId: "not-a-uuid",
        from: "noreply@example.eu",
        readToken: () => "tok",
      }),
    ).toThrow("UUID");

    expect(() =>
      createScalewayTemMailer({
        projectId: PROJECT_ID,
        from: "noreply@example.eu",
        baseUrl: "http://api.scaleway.com",
        readToken: () => "tok",
      }),
    ).toThrow("https://");

    const failing = createScalewayTemMailer({
      projectId: PROJECT_ID,
      from: "noreply@example.eu",
      readToken: () => "super-secret-scw-key",
      fetch: () => Promise.resolve(new Response("unauthorized", { status: 401 })),
    });
    let errMsg = "";
    try {
      await failing.send({ to: "a@example.eu", subject: "Hi", text: "Hello" });
    } catch (error) {
      errMsg = (error as Error).message;
    }
    expect(errMsg).toContain("HTTP 401");
    expect(errMsg).not.toContain("super-secret-scw-key");
  });
});

describe("what the review found", () => {
  const message = { to: "user@example.de", subject: "Code", text: "123456" };
  const mailer = (fetch: MailFetch, more: { timeoutMs?: number; readToken?: () => string | Promise<string> } = {}) =>
    createScalewayTemMailer({ projectId: PROJECT_ID, from: "noreply@example.eu", readToken: () => "key", fetch, ...more });
  const failure = (sent: Promise<unknown>) => sent.then(() => undefined, (error: unknown) => error as MailError);

  test("an address is one address, and no error repeats it", () => {
    for (const to of ["a,b@example.com", "a@example.com,b@example.com", "a;b@example.com", '"a"@example.com', "a@example.com\u0007", "a(x)@example.com"]) {
      expect(() => validateMessage({ ...message, to })).toThrow(/^invalid email address$/);
    }
    expect(() => validateMessage({ ...message, subject: "a\u2028b" })).toThrow("invalid email subject");
  });

  test("a name in Reply-To adds no address", async () => {
    const replyTo = async (name: string) => {
      let value: unknown;
      await mailer((_, init) => {
        value = (JSON.parse(String(init?.body)) as { additional_headers: { value: string }[] }).additional_headers[0]?.value;
        return Promise.resolve(Response.json({ emails: [{ id: "1" }] }));
      }).send({ ...message, replyTo: { email: "help@example.eu", name } });
      return String(value);
    };
    expect(await replyTo('Evil <evil@example.com>, "x\\')).toBe('"Evil <evil@example.com>, \\"x\\\\" <help@example.eu>');
    const long = `Käufer <evil@example.com>, ${"ü".repeat(60)}`;
    const header = await replyTo(long);
    const words = header.replace(/ <help@example\.eu>$/, "").split(" ");
    expect(words.length).toBeGreaterThan(1);
    expect(words.every((word) => word.length <= 75 && /^=\?UTF-8\?B\?[A-Za-z0-9+/]+=*\?=$/.test(word))).toBe(true);
    expect(words.map((word) => Buffer.from(word.slice(10, -2), "base64").toString()).join("")).toBe(long);
  });

  test("sends once, and says whether a second time could send twice", async () => {
    let calls = 0;
    const answer = (response: () => Promise<Response>) =>
      failure(mailer(() => ((calls += 1), response())).send(message)).then((error) => [error?.name, error?.outcomeUnknown, error?.status]);
    expect(await answer(() => Promise.resolve(new Response("no", { status: 403 })))).toEqual(["MailError", false, 403]);
    expect(await answer(() => Promise.resolve(new Response("no", { status: 502 })))).toEqual(["MailError", true, 502]);
    expect(await answer(() => Promise.reject(new TypeError("lost")))).toEqual(["MailError", true, undefined]);
    expect(await answer(() => Promise.resolve(new Response("not json")))).toEqual(["MailError", true, 200]);
    expect(await answer(() => Promise.resolve(Response.json(null)))).toEqual(["MailError", true, 200]);
    expect(calls).toBe(5);
  });

  test("has an upper limit for recipients and bodies, and carries the key to no other address", async () => {
    expect(() => validateMessage({ ...message, to: Array.from({ length: 51 }, () => "a@example.com") })).toThrow("recipients");
    expect(() => validateMessage({ ...message, text: "x".repeat(512 * 1024 + 1) })).toThrow("text body");
    expect(() => validateMessage({ ...message, html: "x".repeat(512 * 1024 + 1) })).toThrow("html body");
    let redirect: unknown;
    await mailer((_, init) => {
      redirect = init?.redirect;
      return Promise.resolve(Response.json({ emails: [{ id: "1" }] }));
    }).send(message);
    expect(redirect).toBe("error");
  });

  test("ends at the time limit and with the caller's signal", async () => {
    const silent: MailFetch = (_, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    const late = { outcomeUnknown: true, cause: { name: "TimeoutError" } };
    expect(await failure(mailer(silent, { timeoutMs: 20 }).send(message))).toMatchObject(late);
    expect(await failure(mailer(silent).send(message, AbortSignal.timeout(20)))).toMatchObject(late);
  });

  test("takes the key from an async reader, and never shows one that fits no header", async () => {
    let token: string | null = null;
    const fetch: MailFetch = (_, init) => {
      token = new Headers(init?.headers).get("x-auth-token");
      return Promise.resolve(Response.json({ emails: [{ id: "1" }] }));
    };
    await mailer(fetch, { readToken: () => Promise.resolve("from-secret\n") }).send(message);
    expect(String(token)).toBe("from-secret");
    const error = await failure(mailer(fetch, { readToken: () => "geheim-ключ" }).send(message));
    expect(error?.message).toBe("Scaleway TEM secret token is empty or malformed");
  });
});
