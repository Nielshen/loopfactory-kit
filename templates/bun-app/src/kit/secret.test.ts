import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { secret, SecretError } from "./secret.ts";

const before = process.env["APP_SECRETS_DIR"];
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bun-app-secret-"));
  process.env["APP_SECRETS_DIR"] = dir;
});
afterEach(async () => {
  if (before === undefined) delete process.env["APP_SECRETS_DIR"];
  else process.env["APP_SECRETS_DIR"] = before;
  await rm(dir, { recursive: true });
});

const refusal = async (name: string) => {
  const error = (await secret(name).catch((e: unknown) => e)) as Error;
  expect(error).toBeInstanceOf(SecretError);
  return error;
};

test("a changed value is there at the next call", async () => {
  await Bun.write(join(dir, "mail-key"), "one\n");
  expect(await secret("mail-key")).toBe("one");
  await Bun.write(join(dir, "mail-key"), "two");
  expect(await secret("mail-key")).toBe("two");
});

test("only one line break at the end is left out", async () => {
  for (const [content, value] of [
    ["-----BEGIN\nabc\n-----END\n", "-----BEGIN\nabc\n-----END"],
    ["a\r\n", "a"],
    [" a \n\n", " a \n"],
  ] as const) {
    await Bun.write(join(dir, "key"), content);
    expect(await secret("key")).toBe(value);
  }
});

test("a value that is missing or cannot be one throws, and no error says what the file holds", async () => {
  expect((await refusal("gone")).message).toBe("secret gone: its file cannot be read (ENOENT)");
  for (const [content, why] of [
    ["", "is empty"],
    [" \n", "is empty"],
    [new Uint8Array([...Buffer.from("hunter2"), 0xff]), "is not UTF-8 text"],
    ["hunter2".padEnd(64 * 1024 + 1, "x"), "is larger than 65536 bytes"],
  ] as const) {
    await Bun.write(join(dir, "key"), content);
    const error = await refusal("key");
    expect(error.message).toBe(`secret key: its file ${why}`);
    expect([error.stack, Bun.inspect(error)].join()).not.toContain("hunter2");
  }
}, 20_000);

test("a name leads to no other file, and a wrong one is not repeated", async () => {
  for (const name of ["../key", "a/b", "", ".", "Key", "sk_live_1"]) expect((await refusal(name)).message).toBe("this is no name of a secret in [secrets] in app.toml");
});

test("without the directory it says what to do", async () => {
  delete process.env["APP_SECRETS_DIR"];
  expect((await refusal("mail-key")).message).toContain("[secrets] in app.toml");
});
