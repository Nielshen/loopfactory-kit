import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeMailer, createScalewayTemMailer, mailerFromEnv, validateMessage } from "./index.ts";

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
    expect(seen[0]?.body.additional_headers).toEqual([{ key: "Reply-To", value: "Support <support@shop.example.eu>" }]);

    // Rotating the secret file takes effect on the next send without restarting.
    writeFileSync(keyFile, "scw-secret-token-v2\n");
    await mailer.send({ to: "user@example.de", subject: "Code", text: "123456" });
    expect(seen[1]?.token).toBe("scw-secret-token-v2");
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
