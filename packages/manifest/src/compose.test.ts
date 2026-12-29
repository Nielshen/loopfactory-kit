import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { type AddressInfo, connect as dial } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { connect, createServer } from "node:tls";
import { clientOptions } from "../../../templates/bun-app/src/kit/db.ts";
import { standaloneCommand } from "./cli-standalone.ts";
import { renderComposeBundle } from "./compose.ts";
import { parseAppManifest } from "./parse.ts";

const IMAGE = "registry.example.com/shop@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

describe("renderComposeBundle", () => {
  test("minimal Postgres SaaS app includes app, caddy and postgres — and omits NATS and S3", () => {
    const parsed = parseAppManifest(`
schema = 1
[network]
public = ["shop.example.com"]
[capabilities]
postgres = true
`);
    if (!("manifest" in parsed) || parsed.manifest === undefined) {
      throw new Error(`expected valid manifest: ${JSON.stringify(parsed)}`);
    }

    const bundle = renderComposeBundle(parsed.manifest, { appName: "shop", image: IMAGE });
    expect(Object.keys(bundle.files).toSorted()).toEqual([".env.example", "Caddyfile", "NOTES.md", "compose.yaml", "postgres-tls.sh"]);
    expect(bundle.warnings).toEqual([]);

    const compose = Bun.YAML.parse(bundle.files["compose.yaml"] ?? "") as {
      services: Record<string, Record<string, unknown>>;
      volumes: Record<string, unknown>;
    };
    expect(Object.keys(compose.services).toSorted()).toEqual(["app", "caddy", "postgres", "postgres-tls"]);
    expect(compose.services.nats).toBeUndefined();
    expect(compose.services.app?.read_only).toBe(true);
    expect(compose.services.app?.cap_drop).toEqual(["ALL"]);
    expect(compose.services.postgres?.volumes).toContain("./initdb:/docker-entrypoint-initdb.d:ro");
    expect(bundle.files.Caddyfile).toContain("shop.example.com");
    expect(bundle.files.Caddyfile).toContain("reverse_proxy app:8080");
    expect(bundle.files[".env.example"]).toContain("POSTGRES_PASSWORD=");
    expect(bundle.files[".env.example"]).not.toContain("FILES_S3_");
    expect(bundle.files[".env.example"]).not.toContain("OIDC_ISSUER");
    expect(bundle.files["NOTES.md"]).toContain("@loopfactory/auth");
    expect(bundle.files["NOTES.md"]).toContain("Nobody has started such a bundle with Docker yet");
  });

  test("full app with NATS, blobstore, OIDC login and [secrets] wires every requested capability", () => {
    const parsed = parseAppManifest(`
schema = 1
[network]
public = ["app.example.com"]
[capabilities]
postgres = true
blobstore = true
keyvalue = true
[login]
users = "team"
[secrets]
mail-key = "SMTP API key"
`);
    if (!("manifest" in parsed) || parsed.manifest === undefined) {
      throw new Error(`expected valid manifest: ${JSON.stringify(parsed)}`);
    }

    const bundle = renderComposeBundle(parsed.manifest, {
      appName: "acme-app",
      image: IMAGE,
      port: 3000,
    });
    const compose = Bun.YAML.parse(bundle.files["compose.yaml"] ?? "") as {
      services: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(compose.services).toSorted()).toEqual(["app", "caddy", "nats", "postgres", "postgres-tls"]);
    expect(compose.services.nats?.command).toEqual(["-js", "-sd", "/data"]);
    expect(compose.services.app?.volumes).toEqual(["./secrets:/run/app-secrets:ro", "./oidc:/run/app-oidc:ro", "postgres_ca:/run/postgres-ca:ro"]);
    const env = compose.services.app?.environment as Record<string, string>;
    expect(env.PORT).toBe("3000");
    expect(env.NATS_URL).toBe("nats://nats:4222");
    expect(env.APP_SECRETS_DIR).toBe("/run/app-secrets");
    expect(env.AUTH_HOSTS).toBe("app.example.com");
    expect(bundle.files.Caddyfile).toContain("reverse_proxy app:3000");
    expect(bundle.files[".env.example"]).toContain("FILES_S3_BUCKET=");
    expect(bundle.files[".env.example"]).toContain("OIDC_ISSUER=");
    expect(bundle.files["NOTES.md"]).toContain("secrets/mail-key");
    expect(bundle.files["NOTES.md"]).toContain("https://app.example.com/auth/callback");
  });

  test("static site renders caddy-only compose stack with static Caddyfile", () => {
    const parsed = parseAppManifest(`
schema = 1
kind = "static"
[static]
dir = "dist"
spa = true
[network]
public = ["docs.example.com"]
`);
    if (!("manifest" in parsed) || parsed.manifest === undefined) {
      throw new Error(`expected valid manifest: ${JSON.stringify(parsed)}`);
    }

    const bundle = renderComposeBundle(parsed.manifest, { appName: "docs" });
    expect(Object.keys(bundle.files).toSorted()).toEqual(["Caddyfile", "NOTES.md", "compose.yaml"]);
    const compose = Bun.YAML.parse(bundle.files["compose.yaml"] ?? "") as {
      services: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(compose.services)).toEqual(["caddy"]);
    expect(bundle.files.Caddyfile).toContain("try_files {path} {path}/index.html /index.html");
  });

  test("CLI standalone --compose works without --gateway or --ingress-class", () => {
    const parsed = parseAppManifest(`
schema = 1
[network]
public = ["shop.example.com"]
[capabilities]
postgres = true
`);
    if (!("manifest" in parsed) || parsed.manifest === undefined) {
      throw new Error(`expected valid manifest: ${JSON.stringify(parsed)}`);
    }

    const cmd = standaloneCommand(["--compose", "--name", "shop", "--image", IMAGE]);
    expect(cmd.unused(parsed.manifest, false)).toEqual([]);
    const bundle = cmd.render(parsed.manifest, false);
    expect(bundle.files["compose.yaml"]).toContain("postgres:17-trixie");
  });

  describe("fails closed", () => {
    const render = (toml: string, more: Partial<Parameters<typeof renderComposeBundle>[1]> = {}) => {
      const parsed = parseAppManifest(toml);
      if (!("manifest" in parsed) || parsed.manifest === undefined) throw new Error(JSON.stringify(parsed));
      const { files } = renderComposeBundle(parsed.manifest, { appName: "my-shop", image: IMAGE, ...more });
      const { services } = Bun.YAML.parse(files["compose.yaml"] ?? "") as { services: Record<string, Record<string, unknown>> };
      return { files, services, env: services.app?.environment as Record<string, string> };
    };
    const FULL = `
schema = 1
[network]
public = ["shop.example.com"]
[capabilities]
postgres = true
blobstore = true
keyvalue = true
[login]
users = "team"
`;

    test("only caddy opens ports, and the app is not root", () => {
      const { services } = render(FULL);
      expect(Object.keys(services).filter((name) => services[name]?.ports !== undefined)).toEqual(["caddy"]);
      expect(services.app?.user).toBe("1000:1000");
      expect(services.app?.security_opt).toEqual(["no-new-privileges:true"]);
    });

    test("an unchanged .env.example gives no password, no key and nobody a way in", () => {
      const { files, env } = render(FULL);
      const example = (files[".env.example"] ?? "").split("\n");
      for (const name of ["POSTGRES_PASSWORD", "FILES_S3_ACCESS_KEY_ID", "FILES_S3_SECRET_ACCESS_KEY", "OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_ANY_USER"]) {
        expect(example).toContain(`${name}=`);
      }
      expect(env.OIDC_ANY_USER).toBe("${OIDC_ANY_USER:-}");
      expect(env.DATABASE_URL).toContain("${POSTGRES_PASSWORD:?");
    });

    test("[login] gets the variables @loopfactory/auth reads, --oidc alone a client secret", () => {
      const { env } = render(FULL);
      expect(env.OIDC_CLIENT_KEY_FILE).toBe("/run/app-oidc/client-key");
      expect(env.OIDC_CLIENT_SECRET).toBeUndefined();
      const own = render("schema = 1\n", { oidc: true }).env;
      expect(own.OIDC_CLIENT_SECRET).toBe("${OIDC_CLIENT_SECRET:-}");
      expect(own.OIDC_CLIENT_KEY_FILE).toBeUndefined();
    });

    test("the app and Postgres name the same database, and it counts as ready only over TCP", () => {
      const { services, env } = render(FULL);
      expect(env.DATABASE_URL).toContain("/${POSTGRES_DB:-my_shop}?");
      expect(services.postgres?.environment).toMatchObject({ POSTGRES_DB: "${POSTGRES_DB:-my_shop}" });
      expect(JSON.stringify(services.postgres?.healthcheck)).toContain("-h 127.0.0.1");
    });

    test("a variable of --env stays as it is and replaces none of the bundle's", () => {
      expect(render(FULL, { env: { PRICE: "5$HOME" } }).env.PRICE).toBe("5$$HOME");
      expect(() => render(FULL, { env: { DATABASE_URL: "postgres://elsewhere" } })).toThrow("DATABASE_URL");
    });
  });
});

describe("Postgres in the bundle speaks TLS", () => {
  const parsed = parseAppManifest("schema = 1\n[capabilities]\npostgres = true\n");
  if (!("manifest" in parsed) || parsed.manifest === undefined) throw new Error(JSON.stringify(parsed));
  const { files } = renderComposeBundle(parsed.manifest, { appName: "my-shop", image: IMAGE });
  interface Service {
    image?: string;
    entrypoint?: string[];
    command?: string[];
    environment?: Record<string, string>;
    volumes?: string[];
    depends_on?: Record<string, { condition: string }>;
  }
  const { services, volumes } = Bun.YAML.parse(files["compose.yaml"] ?? "") as { services: Record<string, Service>; volumes: Record<string, unknown> };

  /** The app's variables as Compose fills them in, from the example with a password. */
  const appEnv = (): Record<string, string> => {
    const env = Object.fromEntries((files[".env.example"] ?? "").split("\n").flatMap((line) => (/^[A-Z]/.test(line) ? [line.split("=", 2) as [string, string]] : [])));
    env.POSTGRES_PASSWORD = "0123abcd";
    const filled = (text: string) => text.replace(/\$\{(\w+):[-?]([^}]*)\}/g, (_, name: string, other: string) => env[name] || other);
    return Object.fromEntries(Object.entries(services.app?.environment ?? {}).map(([name, value]) => [name, filled(value)]));
  };

  test("the key's volume goes to Postgres alone, and nothing starts before the certificate is there", () => {
    const holders = (volume: string) => Object.keys(services).filter((name) => services[name]?.volumes?.some((one) => one.startsWith(`${volume}:`))).toSorted();
    expect(holders("postgres_tls")).toEqual(["postgres", "postgres-tls"]);
    expect(holders("postgres_ca")).toEqual(["app", "postgres-tls"]);
    expect(Object.keys(volumes)).toEqual(expect.arrayContaining(["postgres_tls", "postgres_ca"]));
    expect(services.postgres?.depends_on).toEqual({ "postgres-tls": { condition: "service_completed_successfully" } });
    expect(services["postgres-tls"]?.image).toBe(services.postgres?.image ?? "");
    expect(services.postgres?.command).toEqual(["postgres", "-c", "ssl=on", "-c", "ssl_cert_file=/run/postgres-tls/server.crt", "-c", "ssl_key_file=/run/postgres-tls/server.key"]);
  });

  test("an app without Postgres gets none of it", () => {
    const plain = parseAppManifest("schema = 1\n");
    if (!("manifest" in plain) || plain.manifest === undefined) throw new Error(JSON.stringify(plain));
    const bundle = renderComposeBundle(plain.manifest, { appName: "my-shop", image: IMAGE });
    expect(Object.keys(bundle.files)).not.toContain("postgres-tls.sh");
    expect(JSON.stringify(bundle.files)).not.toContain("postgres-ca");
  });

  // CI has openssl.
  describe.skipIf(Bun.which("openssl") === null)("the certificate", () => {
    let dir: string;
    const at = (...path: string[]) => join(dir, ...path);
    const text = (...path: string[]) => Bun.file(at(...path)).text();
    /** As the service calls it, with folders of this test and its user in place of the volumes and Postgres's. */
    const run = async () => {
      const [shell, , , , owner] = services["postgres-tls"]?.entrypoint ?? [];
      expect([shell, owner]).toEqual(["sh", "postgres"]);
      const done = Bun.spawn(["sh", at("postgres-tls.sh"), at("tls"), at("ca"), userInfo().username], { stdout: "ignore", stderr: "pipe" });
      const said = await new Response(done.stderr).text();
      if ((await done.exited) !== 0) throw new Error(said);
    };

    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), "compose-tls-"));
      await Promise.all([mkdir(at("tls")), mkdir(at("ca")), Bun.write(at("postgres-tls.sh"), files["postgres-tls.sh"] ?? "")]);
      await run();
    });
    afterAll(() => rm(dir, { recursive: true }));

    test("only its owner reads the key, and the app's folder holds the certificate alone", async () => {
      expect((await stat(at("tls", "server.key"))).mode & 0o777).toBe(0o600);
      expect((await stat(at("ca", "ca.crt"))).mode & 0o777).toBe(0o644);
      expect((await readdir(at("tls"))).toSorted()).toEqual(["server.crt", "server.key"]);
      expect(await readdir(at("ca"))).toEqual(["ca.crt"]);
      expect(await text("ca", "ca.crt")).not.toContain("KEY");
    });

    test("a further start keeps it, and gives the app its file again", async () => {
      const before = [await text("tls", "server.key"), await text("tls", "server.crt")];
      await rm(at("ca", "ca.crt"));
      await run();
      expect([await text("tls", "server.key"), await text("tls", "server.crt")]).toEqual(before);
      expect(await text("ca", "ca.crt")).toBe(before[1] ?? "");
    });

    test("a first start that was cut off before the certificate is made up for", async () => {
      await rm(at("tls", "server.crt"));
      await run();
      expect(await text("ca", "ca.crt")).toBe(await text("tls", "server.crt"));
    });

    test("the bun-app template takes the bundle's variables and verifies the server by name", async () => {
      const env = appEnv();
      expect(services.app?.volumes).toContain("postgres_ca:/run/postgres-ca:ro");
      const settings = clientOptions({ ...env, PGSSLROOTCERT: env.PGSSLROOTCERT?.replace("/run/postgres-ca", at("ca")) });
      expect(settings).toMatchObject({ host: "postgres", port: 5432, user: "app", password: "0123abcd", database: "my_shop", ssl: { rejectUnauthorized: true } });
      const { ca } = settings.ssl as { ca: string };

      const server = createServer({ key: await text("tls", "server.key"), cert: await text("tls", "server.crt") }, (socket) => socket.end());
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      /** As the client does: TLS on an open connection, with the URL's host as the name. */
      const verified = (servername: string) =>
        new Promise<boolean>((resolve, reject) => {
          const socket = connect({ socket: dial(port, "127.0.0.1"), servername, rejectUnauthorized: true, ca }, () => {
            resolve(socket.authorized);
            socket.destroy();
          });
          socket.on("error", reject);
        });
      try {
        expect(await verified(String(settings.host))).toBe(true);
        await expect(verified("elsewhere")).rejects.toThrow();
      } finally {
        server.close();
      }
    });
  });
});
