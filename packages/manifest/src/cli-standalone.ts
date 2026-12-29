import { join } from "node:path";
import { parseArgs } from "node:util";
import type { CliIo } from "./cli.ts";
import { renderComposeBundle } from "./compose.ts";
import { standaloneBundle } from "./standalone-bundle.ts";
import type { StandaloneBundle } from "./standalone-bundle.ts";
import type { AppManifestV1, EgressRule, GatewayRef, StandaloneContext } from "./types.ts";

export const STANDALONE_USAGE = `usage: lf-manifest standalone [dir] --name <app> --image <image> [options]

Renders dir/app.toml (dir defaults to .) into plain Kubernetes YAML that runs
the app on any cluster. A static site gives a Caddyfile instead.

  --name <app>               the app's name, and that of every object
  --image <image>            the container image, best as <image>@sha256:<digest>
  --namespace <namespace>    default: the app's name
  --out <folder>             write the files there; without it the YAML goes to
                             stdout and the notes to stderr
  --compose                  render a Docker Compose + Caddy stack instead of
                             Kubernetes YAML (single-VPS exit bundle)
  --force                    overwrite files in --out

Requests, needed when app.toml names public domains (one of the first two):
  --gateway <[namespace/]name[:listener]>
                             the Gateway for an HTTPRoute (Gateway API)
  --ingress-class <class>    an Ingress of this class instead
  --ingress-namespace <ns>   only pods there reach the app: the proxy's namespace

The app:
  --port <port>              the port it listens on (default 8080), set as PORT
  --health-port <port>       the port that answers /healthz, if another, set as
                             HEALTH_PORT
  --pull-secret <secret>     the Secret for a private registry
  --env <NAME=value>         a further variable, never a secret; repeatable

What app.toml asks for comes from Secrets you make, <app>-postgres, <app>-nats,
<app>-s3 and, for [login] and [secrets], <app>-oidc and <app>-secrets; NOTES.md
lists their keys.
  --postgres-ca              <app>-postgres also holds ca.crt
  --postgres-port <port>     the port of the Postgres pods (default 5432)
  --nats-url <url>           a NATS server without TLS and user, for <app>-nats
  --nats-port <port>         the port of the NATS pods (default 4222)
  --oidc                     wire <app>-oidc without [login], for sign-in code
                             of your own

Outside addresses, closed unless you open them:
  --allow-egress <cidr:port> such as 203.0.113.7/32:5432; repeatable
  --open-outbound            the ports of [network] outbound, and 443 for S3 and
                             OIDC, to every public address

  --help                     this text`;

const OPTIONS = {
  name: { type: "string" },
  image: { type: "string" },
  namespace: { type: "string" },
  out: { type: "string" },
  compose: { type: "boolean" },
  force: { type: "boolean" },
  gateway: { type: "string" },
  "ingress-class": { type: "string" },
  "ingress-namespace": { type: "string" },
  port: { type: "string" },
  "health-port": { type: "string" },
  "pull-secret": { type: "string" },
  env: { type: "string", multiple: true },
  "postgres-ca": { type: "boolean" },
  "postgres-port": { type: "string" },
  "nats-url": { type: "string" },
  "nats-port": { type: "string" },
  oidc: { type: "boolean" },
  "allow-egress": { type: "string", multiple: true },
  "open-outbound": { type: "boolean" },
} as const;

/** The context's fields by the flag a person typed, for error messages. */
const FLAGS: Readonly<Record<string, string>> = {
  appName: "--name",
  namespace: "--namespace",
  image: "--image",
  gateway: "--gateway",
  ingressClassName: "--ingress-class",
  ingressNamespace: "--ingress-namespace",
  port: "--port",
  healthPort: "--health-port",
  imagePullSecret: "--pull-secret",
  env: "--env",
  natsUrl: "--nats-url",
  natsPort: "--nats-port",
  postgresPort: "--postgres-port",
  allowEgress: "--allow-egress",
};

/** All a static site takes. */
const FOR_ANY_APP = new Set(["name", "out", "force", "compose"]);
/** Options accepted by `--compose`. */
const FOR_COMPOSE = new Set(["name", "image", "out", "force", "compose", "port", "env", "oidc"]);
/** Nothing without a Deployment. */
const FOR_A_POD = new Set(["image", "pull-secret", "health-port", "env"]);

/** A command line that cannot be run: exit code 2. */
export class UsageError extends Error {}

export interface StandaloneCommand {
  dir: string;
  out?: string;
  force: boolean;
  /**
   * The bundle of a valid manifest; `component` for an app that is a
   * WebAssembly component. Throws a `UsageError` for a missing or wrong option.
   */
  render(manifest: AppManifestV1, component: boolean): StandaloneBundle;
  /** The options given that change nothing for this app. */
  unused(manifest: AppManifestV1, component: boolean): string[];
}

/** Reads the arguments after `standalone`. Throws a `UsageError`. */
export function standaloneCommand(args: readonly string[]): StandaloneCommand {
  const { values, positionals } = parse(args);
  if (positionals.length > 1) throw new UsageError(`one directory at most, found ${positionals.join(" ")}`);
  return {
    dir: positionals[0] ?? ".",
    ...(values.out === undefined ? {} : { out: values.out }),
    force: values.force ?? false,
    unused(manifest, component) {
      if (values.compose) {
        const allowed = manifest.kind === "static" ? FOR_ANY_APP : FOR_COMPOSE;
        return Object.keys(values)
          .filter((option) => !allowed.has(option))
          .map((option) => `--${option}`);
      }
      const given = Object.keys(values).filter((option) => !(manifest.kind === "static" ? FOR_ANY_APP.has(option) : !(component && FOR_A_POD.has(option))));
      return given.map((option) => `--${option}`);
    },
    render(manifest, component) {
      requireOptions(manifest, component, values);
      try {
        if (values.compose) {
          const parsedPort = port("--port", values.port);
          return renderComposeBundle(manifest, {
            appName: values.name ?? "",
            ...(values.image === undefined ? {} : { image: values.image }),
            ...(parsedPort === undefined ? {} : { port: parsedPort }),
            ...(values.env === undefined ? {} : { env: Object.fromEntries(values.env.map(variable)) }),
            ...(values.oidc ? { oidc: true } : {}),
            ...(component ? { component: true } : {}),
          });
        }
        return standaloneBundle(manifest, { ...context(values, manifest), ...(component ? { component } : {}) });
      } catch (error) {
        throw error instanceof UsageError ? error : new UsageError(byFlag(String((error as Error).message)));
      }
    },
  };
}

/** Writes the bundle to a folder, or to stdout with the notes on stderr. Returns the exit code. */
export async function writeBundle(bundle: StandaloneBundle, command: StandaloneCommand, io: CliIo): Promise<number> {
  for (const { path, message } of bundle.warnings) io.err(`note: ${path}: ${message}`);
  for (const { name, keys } of bundle.secrets) {
    io.err(`needs Secret ${name}: ${keys.map((k) => (k.optional ? `${k.key} (optional)` : k.key)).join(", ")}`);
  }
  const files = Object.entries(bundle.files);
  if (command.out === undefined) {
    for (const [name, content] of files) if (name !== "NOTES.md") io.out(content.trimEnd());
    return 0;
  }
  const paths = files.map(([name, content]) => [join(command.out ?? "", name), content] as const);
  if (!command.force) {
    for (const [path] of paths) {
      if ((await io.readFile(path)) === undefined) continue;
      io.err(`${path}: exists already; --force overwrites it`);
      return 1;
    }
  }
  for (const [path, content] of paths) {
    try {
      await io.writeFile(path, content);
    } catch (error) {
      io.err(`${path}: cannot be written: ${String((error as Error).message)}`);
      return 1;
    }
    io.out(`${path}: written`);
  }
  return 0;
}

function parse(args: readonly string[]) {
  try {
    return parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true });
  } catch (error) {
    // Its first sentence says it; the rest explains `--`.
    throw new UsageError(String((error as Error).message).split(". ")[0]);
  }
}

type Values = ReturnType<typeof parse>["values"];

/** Names every missing option at once. */
function requireOptions(manifest: AppManifestV1, component: boolean, values: Values): void {
  const missing: string[] = [];
  if (values.name === undefined) missing.push("--name <app>");
  if (manifest.kind !== "static") {
    if (values.image === undefined && !component) missing.push("--image <image>");
    if (!values.compose && manifest.network?.public?.length && values.gateway === undefined && values["ingress-class"] === undefined) {
      missing.push("--gateway <namespace/name> or --ingress-class <class>, since app.toml names public domains");
    }
  }
  if (missing.length) throw new UsageError(missing.map((option) => `missing ${option}`).join("\n"));
}

function context(values: Values, manifest: AppManifestV1): StandaloneContext {
  const name = values.name ?? "";
  return definedOnly({
    appName: name,
    namespace: values.namespace ?? name,
    image: values.image,
    imagePullSecret: values["pull-secret"],
    port: port("--port", values.port),
    healthPort: port("--health-port", values["health-port"]),
    postgresUrlSecret: { name: `${name}-postgres`, ...(values["postgres-ca"] ? { caKey: "ca.crt" } : {}) },
    postgresPort: port("--postgres-port", values["postgres-port"]),
    natsUrl: values["nats-url"],
    natsPort: port("--nats-port", values["nats-port"]),
    natsSecret: values["nats-url"] === undefined ? { name: `${name}-nats` } : undefined,
    s3Secret: { name: `${name}-s3` },
    oidcSecret: values.oidc || manifest.login ? { name: `${name}-oidc` } : undefined,
    appSecret: manifest.secrets ? { name: `${name}-secrets` } : undefined,
    env: values.env && Object.fromEntries(values.env.map(variable)),
    allowEgress: values["allow-egress"]?.map(egress),
    openOutbound: values["open-outbound"],
    gateway: values.gateway === undefined ? undefined : gateway(values.gateway),
    ingressNamespace: values["ingress-namespace"],
    ingressClassName: values["ingress-class"],
  });
}

type Loose<T> = { [K in keyof T]?: T[K] | undefined };

function definedOnly(ctx: Loose<StandaloneContext>): StandaloneContext {
  return Object.fromEntries(Object.entries(ctx).filter(([, value]) => value !== undefined)) as unknown as StandaloneContext;
}

function port(flag: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d{1,5}$/.test(value)) throw new UsageError(`invalid ${flag} ${JSON.stringify(value)}: expected a port from 1 to 65535`);
  return Number(value);
}

/** The value is not echoed: it may be a secret that does not belong here. */
function variable(entry: string): [string, string] {
  const at = entry.indexOf("=");
  if (at < 1) throw new UsageError("invalid --env: expected NAME=value");
  return [entry.slice(0, at), entry.slice(at + 1)];
}

function egress(entry: string): EgressRule {
  const [, cidr, digits] = /^(.+\/\d+):(\d+)$/.exec(entry) ?? [];
  if (cidr === undefined) throw new UsageError(`invalid --allow-egress ${JSON.stringify(entry)}: expected <cidr>:<port>, such as 203.0.113.7/32:5432`);
  return { cidr, port: Number(digits) };
}

function gateway(entry: string): GatewayRef {
  const [, namespace, name = "", sectionName] = /^(?:([^/:]+)\/)?([^/:]+)(?::([^/:]+))?$/.exec(entry) ?? [];
  if (!name) throw new UsageError(`invalid --gateway ${JSON.stringify(entry)}: expected [namespace/]name[:listener]`);
  return { name, ...(namespace === undefined ? {} : { namespace }), ...(sectionName === undefined ? {} : { sectionName }) };
}

/** `invalid appName …` becomes `invalid --name …`. */
function byFlag(message: string): string {
  return message.replace(/^invalid (\w+)/, (whole, field: string) => (FLAGS[field] ? `invalid ${FLAGS[field]}` : whole));
}
