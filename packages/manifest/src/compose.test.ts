import { describe, expect, test } from "bun:test";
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
    expect(Object.keys(bundle.files).toSorted()).toEqual([".env.example", "Caddyfile", "NOTES.md", "compose.yaml"]);
    expect(bundle.warnings).toEqual([]);

    const compose = Bun.YAML.parse(bundle.files["compose.yaml"] ?? "") as {
      services: Record<string, Record<string, unknown>>;
      volumes: Record<string, unknown>;
    };
    expect(Object.keys(compose.services).toSorted()).toEqual(["app", "caddy", "postgres"]);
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
    expect(Object.keys(compose.services).toSorted()).toEqual(["app", "caddy", "nats", "postgres"]);
    expect(compose.services.nats?.command).toEqual(["-js", "-sd", "/data"]);
    expect(compose.services.app?.volumes).toEqual(["./secrets:/run/app-secrets:ro", "./oidc:/run/app-oidc:ro"]);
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
    expect(bundle.files["compose.yaml"]).toContain("postgres:17-alpine");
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
