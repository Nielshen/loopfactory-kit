import { afterAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lint, orderMigrations } from "../../migrate/src/index.ts";
import { authConfigFromEnv } from "./index.ts";
import { readSigningKey } from "./jwt.ts";

const ENV = {
  OIDC_ISSUER: "https://id.example.com",
  OIDC_CLIENT_ID: "client-1",
  OIDC_CLIENT_KEY_FILE: "/etc/app/oidc/client-key.json",
  OIDC_PROJECT: "project-1",
  OIDC_ORGANISATION: "org-1",
  AUTH_HOSTS: "hub.example.com,www.example.com",
};

describe("the environment", () => {
  test("the whole configuration", () => {
    expect(authConfigFromEnv(ENV)).toEqual({
      issuer: "https://id.example.com",
      clientId: "client-1",
      keyFile: "/etc/app/oidc/client-key.json",
      hosts: ["hub.example.com", "www.example.com"],
      members: { project: "project-1", organisation: "org-1" },
      idleMs: 3_600_000,
      absoluteMs: 43_200_000,
    });
  });

  test("lifetimes may only be shorter", () => {
    expect(authConfigFromEnv(ENV, { idleMinutes: 15, absoluteMinutes: 60 })).toMatchObject({ idleMs: 900_000, absoluteMs: 3_600_000 });
    for (const bad of [{ idleMinutes: 61 }, { idleMinutes: 0 }, { idleMinutes: 1.5 }, { absoluteMinutes: 721 }]) {
      expect(() => authConfigFromEnv(ENV, bad)).toThrow("is a whole number from 1 to");
    }
  });

  test("to let everybody in takes a word of its own", () => {
    const open = { ...ENV, OIDC_PROJECT: "", OIDC_ORGANISATION: undefined };
    expect(() => authConfigFromEnv(open)).toThrow("set OIDC_ANY_USER=true");
    expect(() => authConfigFromEnv({ ...open, OIDC_ANY_USER: "false" })).toThrow("set OIDC_ANY_USER=true");
    expect(() => authConfigFromEnv({ ...open, OIDC_ANY_USER: "yes" })).toThrow("true or false");
    expect(authConfigFromEnv({ ...open, OIDC_ANY_USER: "true" }).members).toBeUndefined();
    expect(() => authConfigFromEnv({ ...ENV, OIDC_ORGANISATION: "" })).toThrow("go together");
    expect(() => authConfigFromEnv({ ...ENV, OIDC_ANY_USER: "true" })).toThrow("does not go with");
  });

  test("a missing or wrong value stops the app, by name", () => {
    for (const name of ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_KEY_FILE"]) {
      expect(() => authConfigFromEnv({ ...ENV, [name]: " " })).toThrow(`${name} is not set`);
    }
    for (const OIDC_ISSUER of ["http://id.example.com", "id.example.com", "https://id.example.com?x=1", "https://user:pw@id.example.com"]) {
      expect(() => authConfigFromEnv({ ...ENV, OIDC_ISSUER })).toThrow("OIDC_ISSUER must be");
    }
    for (const AUTH_HOSTS of ["", "https://hub.example.com", "hub.example.com/", "Hub.example.com", "*.example.com", "hub.example.com:443", ","]) {
      expect(() => authConfigFromEnv({ ...ENV, AUTH_HOSTS })).toThrow("AUTH_HOSTS");
    }
  });

  test("on the platform the hosts come from its own variable", () => {
    expect(authConfigFromEnv({ ...ENV, AUTH_HOSTS: undefined, LF_PUBLIC_HOSTS: "hub.example.com" }).hosts).toEqual(["hub.example.com"]);
    expect(authConfigFromEnv({ ...ENV, LF_PUBLIC_HOSTS: "other.example.com" }).hosts).toEqual(["hub.example.com", "www.example.com"]);
  });

  test("this machine, for development", () => {
    expect(authConfigFromEnv({ ...ENV, OIDC_ISSUER: "http://localhost:9000", AUTH_HOSTS: "localhost:8080" })).toMatchObject({ hosts: ["localhost:8080"] });
  });
});

describe("the client's key file", () => {
  const directory = mkdtempSync(join(tmpdir(), "auth-key-"));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));
  const read = (content: unknown) => {
    const path = join(directory, "key.json");
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
    return () => readSigningKey(path, "client-1");
  };
  const pem = (bits: number) => generateKeyPairSync("rsa", { modulusLength: bits, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey;

  test("Zitadel's file, or one written by hand for another issuer", () => {
    expect(read({ keyId: "k", key: pem(2048) })().keyId).toBe("k");
    expect(read({ type: "application", appId: "a", clientId: "client-1", keyId: "k", key: pem(2048) })().keyId).toBe("k");
  });

  test("anything else is refused, and the error quotes none of it", () => {
    for (const [content, message] of [
      ["SECRET", "needs keyId and key"],
      [{ keyId: "k", key: "SECRET" }, "no usable private key"],
      [{ keyId: "k", key: pem(1024) }, "at least 2048 bits"],
      [{ keyId: "k", key: pem(2048), clientId: "client-2" }, "for another client"],
    ] as const) {
      expect(read(content)).toThrow(message);
      expect(read(content)).not.toThrow(/SECRET|BEGIN/);
    }
  });
});

test("the migrations pass the kit's own lint", async () => {
  const names = ["0001_auth.sql", "0002_own_users.sql"] as const;
  const loaded = await Promise.all(
    names.map(async (name) => ({
      name,
      text: await Bun.file(new URL(`../migrations/${name}`, import.meta.url)).text(),
    })),
  );
  const { files, problems } = orderMigrations(loaded);
  expect(problems).toEqual([]);
  expect(files.flatMap((file) => lint(file.name, file.text))).toEqual([]);
});
